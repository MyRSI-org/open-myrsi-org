// =============================================================================
// The Academy clock (CRON_JOBS.academy_clock, every five minutes)
// =============================================================================
// A dated run starting within two hours reminds its roster and its instructors ONCE. Run under the scheduler's lease in
// server.ts, which FAILS OPEN, so two replicas can run one tick: the reminder is claim-first, one conditional UPDATE stamping
// `academy_sessions.reminded_at` (033) WHERE status 'scheduled', not implicit, reminded_at IS NULL and the start still ahead and
// within two hours, RETURNING the rows THIS run stamped. Only those are told and counted; a second replica's identical UPDATE
// matches nothing and tells nobody.
//   - Never late: a run whose start has passed is never claimed, so it is never reminded (a run created inside the
//     window is reminded at the next tick while its start is still ahead).
//   - Never a withdrawn learner: the roster is the run's enrolled and in-progress learners, live and not on the system
//     Client ROLE ID (an org whose Client role cannot be placed is not claimed this tick). Instructors the same.
//   - Orgs: Academy on (read uncached), not suspended, not locked over the member cap (sweeps/orgGate.ts
//     listModuleOrgs); a failed eligibility read advances nothing.
//   - One sweep-log count line per org (`academy_sessions`, `told`, the runs reminded): never an id or a name.
// Staleness of a certificate is read, never a timer: nothing here writes or revokes one. Never throws.

import { supabase, getSystemRoles } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { listModuleOrgs } from '../sweeps/orgGate.js';
import { unknownMinuteDue, type MinuteDueAnswer } from '../sweeps/minuteDue.js';
import { recordSweepActions } from '../sweeps/log.js';
import { REMINDER_WINDOW_MS } from '../../academy.js';
import { tellRunSoon, liveNonClients, runInstructorIds } from './notices.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.academy.clock' });

export const ACADEMY_CLOCK_JOB = 'academy_clock' as const;
/** Runs claimed per tick across every org (the next tick takes the rest while their start is still ahead). */
export const ACADEMY_CLOCK_BATCH = 200;
/** Roster rows per keyset page. */
const ROSTER_PAGE = 500;
const ROSTER_MAX_PAGES = 20;

export interface AcademyClockResult {
    orgs: number;
    /** Runs this tick claimed and reminded. */
    reminded: number;
    /** People told across them. */
    told: number;
    logged: number;
    failed: boolean;
}

interface DueRun { id: string; organization_id: string; course_id: string }

/** The run's learners still on it (enrolled or in progress), with their answer, keyset-paged to an EMPTY page. */
async function rosterOf(organizationId: string, sessionId: string): Promise<Array<{ student_id: number; rsvp: string | null }>> {
    const out: Array<{ id: string; student_id: number; rsvp: string | null }> = [];
    let cursor: string | null = null;
    for (let page = 0; page < ROSTER_MAX_PAGES; page++) {
        let q = supabase.from('academy_enrollments').select('id, student_id, rsvp')
            .eq('organization_id', organizationId).eq('session_id', sessionId).in('status', ['enrolled', 'in_progress']);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(ROSTER_PAGE);
        if (error) throw new Error(`academy clock: the roster could not be read (${error.code ?? 'error'})`);
        const rows = (data ?? []) as Array<{ id: string; student_id: number; rsvp: string | null }>;
        if (rows.length === 0) return out;
        out.push(...rows);
        cursor = rows[rows.length - 1].id;
    }
    throw new Error('academy clock: the roster listing did not end');
}

/** Tell one claimed run's learners and instructors. Returns how many were told. */
async function remind(run: DueRun): Promise<number> {
    const { data: course } = await supabase.from('academy_courses').select('title')
        .eq('id', run.course_id).eq('organization_id', run.organization_id).maybeSingle();
    if (!course) return 0;
    const roster = await rosterOf(run.organization_id, run.id);
    const live = new Set(await liveNonClients(run.organization_id, roster.map((r) => r.student_id)));
    const learners = roster.filter((r) => live.has(r.student_id));
    const instructors = await liveNonClients(run.organization_id, await runInstructorIds(run.id, run.course_id));
    return tellRunSoon(run.organization_id, {
        sessionId: run.id, courseId: run.course_id, courseTitle: (course as { title: string }).title,
        learners: learners.map((r) => r.student_id), instructors,
        confirmed: learners.filter((r) => r.rsvp === 'yes').length,
    });
}

/** The academy_clock cron body (see the file comment). Never throws. */
export async function runAcademyClock(nowMs: number = Date.now(), opts: { due?: MinuteDueAnswer } = {}): Promise<AcademyClockResult> {
    const result: AcademyClockResult = { orgs: 0, reminded: 0, told: 0, logged: 0, failed: false };
    const nowIso = new Date(nowMs).toISOString();
    const soonIso = new Date(nowMs + REMINDER_WINDOW_MS).toISOString();
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('academy', nowMs);
    } catch (e) {
        log.warn('academy clock: the orgs could not be judged; nothing claimed', { kind: e instanceof Error ? e.name : typeof e });
        return { ...result, failed: true };
    }
    result.orgs = orgs.length;
    const remindedByOrg = new Map<string, number>();
    // The minute's answer (sweeps/fiveMinuteDue.ts academyRunSoonDue, the due rule below asked across every org): no run due anywhere
    // reads nothing (each chunk's read would have found nothing).
    const runsDue = (opts.due ?? unknownMinuteDue(nowMs)).mayHave('academy_sessions');
    try {
        for (const chunk of runsDue ? chunksOf(orgs) : []) {
            if (result.reminded >= ACADEMY_CLOCK_BATCH) break;
            // The due rule (the claim below repeats it word for word): scheduled, dated, not yet reminded, starting ahead of
            // now and within two hours.
            const { data, error } = await supabase.from('academy_sessions').select('id, organization_id, course_id')
                .in('organization_id', chunk)
                .eq('status', 'scheduled').eq('is_implicit', false).is('reminded_at', null).gt('starts_at', nowIso).lt('starts_at', soonIso)
                .order('starts_at', { ascending: true }).order('id', { ascending: true })
                .limit(ACADEMY_CLOCK_BATCH - result.reminded);
            if (error) { log.warn('academy clock: due runs could not be read', { code: error.code }); result.failed = true; continue; }
            const rows = (data ?? []) as DueRun[];
            // An org whose Client role cannot be placed is not claimed: its reminders wait for a tick that can judge them.
            const placed = new Set<string>();
            for (const org of new Set(rows.map((r) => r.organization_id))) {
                const clientId = (await getSystemRoles(org).catch(() => null))?.client?.id;
                if (typeof clientId === 'number') placed.add(org);
                else { log.warn('academy clock: a Client role could not be placed; that org waits', { organizationId: org }); result.failed = true; }
            }
            const ids = rows.filter((r) => placed.has(r.organization_id)).map((r) => r.id);
            if (ids.length === 0) continue;
            // The claim: only the rows THIS run stamped are told.
            const { data: won, error: claimError } = await supabase.from('academy_sessions')
                .update({ reminded_at: nowIso }).in('id', ids)
                .eq('status', 'scheduled').eq('is_implicit', false).is('reminded_at', null).gt('starts_at', nowIso).lt('starts_at', soonIso)
                .select('id, organization_id, course_id');
            if (claimError) { log.warn('academy clock: a claim failed', { code: claimError.code }); result.failed = true; continue; }
            for (const run of (won ?? []) as DueRun[]) {
                result.reminded += 1;
                remindedByOrg.set(run.organization_id, (remindedByOrg.get(run.organization_id) ?? 0) + 1);
                try {
                    result.told += await remind(run);
                } catch (e) {
                    // Claimed, so never retried (never late, never twice): the miss is logged.
                    log.warn('academy clock: a claimed run could not be told', { organizationId: run.organization_id, kind: e instanceof Error ? e.name : typeof e });
                    result.failed = true;
                }
            }
        }
    } catch (e) {
        result.failed = true;
        log.warn('academy clock: the tick threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    const lines: SweepLogEntry[] = [...remindedByOrg].map(([organizationId, count]) => ({
        organizationId, job: ACADEMY_CLOCK_JOB, subject: 'academy_sessions', recordId: null, outcome: 'told', count,
    }));
    try { result.logged = (await recordSweepActions(lines)).written; } catch { result.failed = true; }
    return result;
}
