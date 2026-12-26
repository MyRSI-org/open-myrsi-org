// The personnel_away job.
//
// Daily (lib/cronJobs.ts `personnel_away`, run under withCronLease in server.ts). The lease FAILS OPEN, so two replicas
// can run one tick: every transition is a claim-first conditional UPDATE, and only the rows THIS run flipped are told and
// logged; a second replica's identical UPDATE matches nothing and tells nobody.
//
//   1. Spells that ran their course (open, last day before today) are closed: ended_at stamped, ended_by NULL. This only
//      writes down what every read already says (a spell past its last day is not away), so a member is never held off a
//      new spell by an old one, and it runs for every org.
//   2. The day-before notice: an open spell that has started and ends TOMORROW (UTC), not yet told, is claimed on
//      notified_at and its member is told, once: fyi, about_me, bell only, generic words with a link to their own record
//      (no date, no reason). Only for orgs not suspended and not locked over their member cap (sweeps/orgGate.ts, core:
//      no module switch); an org whose facts or Client role cannot be read is not claimed at all (fail closed: its
//      notices wait for a tick that can). A member who left, or who is now a Client, is claimed and told nothing. A spell
//      the member replaces gets notified_at reset (lib/db/absences.ts), so its new last day is told in its turn.
//   3. One sweep-log count line per org and outcome, never a member id or a date.
// Nothing here throws; each half is independent.
import { supabase, getSystemRoles } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
// Direct import, never via the lib/db.js barrel: a test that mocks the barrel must still see the real notify call.
import { notify } from '../notifications.js';
import { OWN_RECORD_LINK, PERSONNEL_NOTICE_SOURCE } from '../personnelChanges.js';
import { utcDayOf } from '../../memberProfile.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.personnel' });

/** Rows claimed per half per tick (the next tick takes the rest). */
export const AWAY_SWEEP_BATCH = 500;
const JOB = 'personnel_away';

/** The bell's words (generic: the record carries the date). */
export const AWAY_ENDS_WORDS = { title: 'Your away ends tomorrow', body: 'Open your record to change or end it.' } as const;
/** The bell's icon key. */
export const AWAY_NOTICE_TYPE = 'personnel_away';

export interface PersonnelAwayResult {
    closed: number;
    told: number;
    claimedSilently: number;
    logged: number;
    failed: boolean;
}

const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Half 1: close every open spell whose last day has passed. The rows THIS run closed, per org. */
async function closeLapsed(today: string, nowIso: string): Promise<{ byOrg: Map<string, number>; failed: boolean }> {
    const byOrg = new Map<string, number>();
    const { data, error } = await supabase.from('member_absences')
        .select('id')
        .is('ended_at', null)
        .lt('ends_on', today)
        .order('ends_on', { ascending: true })
        .order('id', { ascending: true })
        .limit(AWAY_SWEEP_BATCH);
    if (error) {
        log.warn('personnel away: spells past their last day could not be read', { code: error.code });
        return { byOrg, failed: true };
    }
    let failed = false;
    for (const chunk of chunksOf(((data ?? []) as Array<{ id: string }>).map((r) => r.id))) {
        const { data: closed, error: claimError } = await supabase.from('member_absences')
            .update({ ended_at: nowIso, updated_at: nowIso })
            .in('id', chunk)
            .is('ended_at', null)
            .lt('ends_on', today)
            .select('id, organization_id');
        if (claimError) { log.warn('personnel away: a close failed', { code: claimError.code }); failed = true; continue; }
        for (const r of (closed ?? []) as Array<{ organization_id: string }>) byOrg.set(r.organization_id, (byOrg.get(r.organization_id) ?? 0) + 1);
    }
    return { byOrg, failed };
}

interface DueRow { id: string; organization_id: string; user_id: number }

/** The due rows of these orgs: open, started, ending tomorrow, not yet told. */
const dueRows = (today: string, tomorrow: string, limit: number, orgIds: readonly string[] | null) => {
    let q = supabase.from('member_absences')
        .select('id, organization_id, user_id')
        .is('ended_at', null)
        .is('notified_at', null)
        .eq('ends_on', tomorrow)
        .lte('starts_on', today);
    if (orgIds) q = q.in('organization_id', [...orgIds]);
    return q.order('id', { ascending: true }).limit(limit);
};

/** Half 2: the day-before notice. The members told, per org; the rows claimed and told to nobody. */
async function tellEndingTomorrow(today: string, tomorrow: string, nowMs: number, nowIso: string): Promise<{ told: Map<string, number>; silent: number; failed: boolean }> {
    const told = new Map<string, number>();
    // Anything due at all? The org listing is only paid for when it is.
    const { data: some, error: someError } = await dueRows(today, tomorrow, 1, null);
    if (someError) {
        log.warn('personnel away: due spells could not be read', { code: someError.code });
        return { told, silent: 0, failed: true };
    }
    if (((some ?? []) as unknown[]).length === 0) return { told, silent: 0, failed: false };

    let orgs: string[];
    try {
        orgs = await listModuleOrgs(null, nowMs);
    } catch (e) {
        log.warn('personnel away: the orgs could not be judged; nothing claimed', { kind: e instanceof Error ? e.name : typeof e });
        return { told, silent: 0, failed: true };
    }

    let failed = false;
    const due: DueRow[] = [];
    for (const chunk of chunksOf(orgs)) {
        if (due.length >= AWAY_SWEEP_BATCH) break;
        const { data, error } = await dueRows(today, tomorrow, AWAY_SWEEP_BATCH - due.length, chunk);
        if (error) { log.warn('personnel away: due spells could not be read', { code: error.code }); failed = true; break; }
        due.push(...((data ?? []) as DueRow[]));
    }

    // Each org's Client role, placed BEFORE anything of it is claimed: an org whose role cannot be placed waits.
    const clientRole = new Map<string, number>();
    for (const org of new Set(due.map((r) => r.organization_id))) {
        try {
            const id = (await getSystemRoles(org))?.client?.id;
            if (typeof id === 'number' && Number.isSafeInteger(id)) clientRole.set(org, id);
        } catch { /* left unplaced below */ }
    }
    const claimable = due.filter((r) => clientRole.has(r.organization_id));
    if (claimable.length < due.length) {
        log.warn('personnel away: a Client role could not be placed; that org waits', { rows: due.length - claimable.length });
        failed = true;
    }

    const won: DueRow[] = [];
    for (const chunk of chunksOf(claimable.map((r) => r.id))) {
        const { data: flipped, error: claimError } = await supabase.from('member_absences')
            .update({ notified_at: nowIso })
            .in('id', chunk)
            .is('ended_at', null)
            .is('notified_at', null)
            .eq('ends_on', tomorrow)
            .select('id, organization_id, user_id');
        if (claimError) { log.warn('personnel away: a claim failed', { code: claimError.code }); failed = true; continue; }
        won.push(...((flipped ?? []) as DueRow[]));
    }

    let silent = 0;
    const byOrg = new Map<string, number[]>();
    for (const r of won) byOrg.set(r.organization_id, [...(byOrg.get(r.organization_id) ?? []), r.user_id]);
    for (const [organizationId, userIds] of byOrg) {
        // Only the live members not on the Client role; the rest were claimed and are told nothing.
        const { data: members, error: memberError } = await supabase.from('users')
            .select('id, role_id, deleted_at')
            .eq('organization_id', organizationId)
            .in('id', userIds)
            .order('id', { ascending: true })
            .limit(userIds.length);
        if (memberError) {
            log.warn('personnel away: members could not be read; claimed and told nobody', { organizationId, code: memberError.code });
            silent += userIds.length;
            failed = true;
            continue;
        }
        const clientRoleId = clientRole.get(organizationId);
        const live = ((members ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null }>)
            .filter((m) => userIds.includes(m.id) && m.deleted_at === null && m.role_id !== clientRoleId)
            .map((m) => m.id);
        silent += userIds.length - live.length;
        if (live.length === 0) continue;
        try {
            await notify({
                organizationId,
                to: { users: live },
                kind: 'fyi',
                category: 'about_me',
                source: PERSONNEL_NOTICE_SOURCE,
                type: AWAY_NOTICE_TYPE,
                title: AWAY_ENDS_WORDS.title,
                body: AWAY_ENDS_WORDS.body,
                link: OWN_RECORD_LINK,
                push: false,
            });
            told.set(organizationId, live.length);
        } catch (err) {
            log.warn('personnel away: the notice failed', { organizationId, err });
            failed = true;
        }
    }
    return { told, silent, failed };
}

/** The personnel_away cron body (see the file comment). Never throws. */
export async function runPersonnelAway(nowMs: number = Date.now()): Promise<PersonnelAwayResult> {
    const nowIso = new Date(nowMs).toISOString();
    const today = utcDayOf(nowMs);
    const tomorrow = nextDay(today);
    const result: PersonnelAwayResult = { closed: 0, told: 0, claimedSilently: 0, logged: 0, failed: false };
    const lines: SweepLogEntry[] = [];
    try {
        const { byOrg, failed } = await closeLapsed(today, nowIso);
        result.failed = failed;
        for (const [organizationId, count] of byOrg) {
            result.closed += count;
            lines.push({ organizationId, job: JOB, subject: 'member_absences', recordId: null, outcome: 'lapsed', count });
        }
    } catch (e) {
        result.failed = true;
        log.warn('personnel away: the close half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try {
        const { told, silent, failed } = await tellEndingTomorrow(today, tomorrow, nowMs, nowIso);
        result.failed = result.failed || failed;
        result.claimedSilently = silent;
        for (const [organizationId, count] of told) {
            result.told += count;
            lines.push({ organizationId, job: JOB, subject: 'member_absences', recordId: null, outcome: 'told', count });
        }
    } catch (e) {
        result.failed = true;
        log.warn('personnel away: the notice half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try { result.logged = (await recordSweepActions(lines)).written; } catch { result.failed = true; }
    return result;
}
