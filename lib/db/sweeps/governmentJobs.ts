// The two Government jobs, wired: which slices each runs, in which order. server.ts schedules these (CRON_JOBS.government_windows / government_terms)
// inside a lease (the scheduler's for the windows, withCronLease for the terms); the loop itself is government.ts, tested with the slices stubbed.
//
// The windows slices run in this order on purpose: elections first (the part a person is waiting
// on), then motions, then the two recorders. The clock NEVER certifies and never seats: it has
// no path to certify or appoint — the election slice stops at Counted.

import * as electionClock from '../government/electionClock.js';
import * as govClock from '../government/govClock.js';
import * as justiceClock from '../government/justice/clock.js';
import { tickElections } from '../government/electionClock.js';
import { tickMotions, tickBills, tickOrders, tickTerms } from '../government/govClock.js';
import { tickJustice } from '../government/justice/clock.js';
import type { GovJob } from '../../sweeps.js';
import { runGovernmentJob, type GovJobSummary, type GovTickStep } from './government.js';

// Each windows step names its `due` checks: the very definitions its own probe and scans read (the slice modules' *_DUE_CHECK),
// so the tick's one question (gov_clock_due, 072) asks exactly what the slice would (tests/govClockDueGate.test.ts holds them
// together). Read at call time, so a step whose module cannot answer them simply runs. The terms step's pre-read
// (tests/govTermsPreReadParity.test.ts) is read the same way: one that throws walks every org.

export const GOVERNMENT_JOB_STEPS: Readonly<Record<GovJob, readonly GovTickStep[]>> = {
    government_windows: [
        { subject: 'government_election', run: tickElections, due: (n) => [electionClock.ELECTION_DUE_CHECK(n)] },
        { subject: 'government_motion', run: tickMotions, due: (n) => [govClock.MOTION_DUE_CHECK(n)] },
        { subject: 'government_bill', run: tickBills, due: (n) => [govClock.BILL_DUE_CHECK(n)] },
        { subject: 'government_order', run: tickOrders, due: (n) => [govClock.ORDER_DUE_CHECK(n)] },
        // The court's clock (lapses, "proceed or wait", the effects retry, settling moved subjects). It never decides
        // a case: the lapse is the only outcome it writes.
        { subject: 'government_case', run: tickJustice, due: (n) => [justiceClock.CASE_DUE_CHECK(n), justiceClock.SANCTION_DUE_CHECK] },
    ],
    government_terms: [
        // One pre-read per 100 orgs names the orgs with terms work; the rest are not walked (a failed read walks them all).
        { subject: 'government_holder', run: tickTerms, dueOrgs: (lines, n) => govClock.termsDueOrgs(lines, n) },
    ],
};

/** The 5-minute clock: election windows, motion close times, bill stalls, order expiry, the court. */
export function runGovernmentWindows(now?: Date): Promise<GovJobSummary> {
    return runGovernmentJob('government_windows', { steps: GOVERNMENT_JOB_STEPS.government_windows, now });
}

/** The hourly terms pass: the 14-day warning, recorded lapses, departed holders. */
export function runGovernmentTerms(now?: Date): Promise<GovJobSummary> {
    return runGovernmentJob('government_terms', { steps: GOVERNMENT_JOB_STEPS.government_terms, now });
}
