// The people_ops_daily job.
//
// Daily (lib/cronJobs.ts `people_ops_daily`, run under withCronLease in server.ts). The lease FAILS OPEN, so two replicas
// can run one tick: every transition is a claim-first conditional UPDATE, and only the rows THIS run flipped get a log
// line, a resolve, a broadcast and a sweep-log count; a second replica's identical UPDATE matches nothing.
//
//   1. A ban-appeal case still open (outcome NULL, or referred to command) whose ban ENDED (lifted, or past its end) is
//      closed: outcome `closed`, the reason in words, decided by nobody. The claim is conditional on the case still being
//      a ban appeal in the outcome it was read in; a ban that ended stays ended (a re-ban is a new row), so the read of
//      the ban cannot go stale under the claim. For every org not suspended and not locked over its member cap, the hr
//      switch aside (an appeal is core: sweeps/orgGate.ts, `null`); an org the gate cannot judge is not touched.
//      The winner writes one system line on the case, resolves the appeal's v15 owed row (`ban`, the appeal id) and the
//      case's own (referral, asked response) as `system:expired`, and tells open screens with an id-less `hr_update`
//      (a ban appeal is Restricted: its id never rides). A case whose ban row is gone or in another org is left alone.
//   2. The sanction tracker's open work is taken up again (the retry, so a failed write is never left silent).
//   3. The 11-month clearance review: for every org not suspended and not locked, each live member holding a level 4 or
//      higher clearance 11 months past its anchor (the review stamp, or the org's floor for a v15 grant:
//      lib/clearanceLapse.ts) is owed a review (lib/db/clearanceNotices.ts), raised for hr:manager where People Ops is on
//      (uncached), and for admin:user:manage_clearance where it is off (the lapse runs whatever is switched on), ONCE per
//      anchor: not while one is open, and not again when one was raised since the anchor. A refused renewal is asked
//      again once its answered row is pruned; a grant, which stamps, starts the next year. A raise has no row of its own
//      to claim, so this half runs only under a claim that fails CLOSED (lib/cronLock.ts withCronClaim): a second
//      replica, or a lease layer that cannot be read, raises nothing, and the next tick does. It never lowers a
//      clearance: the lapse is a read-time rule.
//   0. The link is a claim on case_id IS NULL, and a lost claim removes the case it wrote). Core like half 1, and before
//      it, so a case filed for an appeal whose ban has ended is closed in the same tick.
//   5. The probation end: for every org with People Ops on (listModuleOrgs('hr'), uncached), each started onboarding
//      track with no verdict whose end has passed, its member live, not deleted and not on the Client role, owes ONE
//      "A probation needs a decision" to hr:manager (lib/db/departureNotices.ts raiseProbationReview), once per end
//      date: not while one is open, and not again when one was raised since the end (an Extend resolves it and moves
//      the end, so the new end raises anew). Like half 3 it raises only under a claim that fails CLOSED (asked for
//      only when an ended probation was read). A raise that lost a race to a verdict or the track ending (the track
//      read again after the raise) is resolved at once, system:closed.
//   6. A transfer post that died after its claim: for every org not suspended and not locked (core, `null`), a transfer
//      case posted 15 minutes to 7 days ago whose request is still Pending, whose member is not in the target unit, with
//      no `transfer_posted` line and its post-stage notice still open, is given back (lib/db/transfers.ts
//      releaseStrandedTransferPosts, a compare-and-set on the claim as read), so it waits on its post again. A post that
//      got past its move (its line written or its notice closed) is never given back; a member in the target unit is left
//      posted.
//   4. One sweep-log count line per org and half, never a case, sanction, track or member id.
// It never decides, lapses or deletes any other case. Nothing here throws.
import { supabase, broadcastToOrg } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
// Direct imports, never via the lib/db.js barrel: a test that mocks the barrel must still see the real calls.
import { resolveNotifications } from '../notifications.js';
import { resolveCaseOwedWork } from '../hrCases.js';
import { APP_CARRIED_KINDS, resumeSanction } from '../sanctions.js';
import { CLEARANCE_REVIEW_SOURCE, raiseClearanceReview } from '../clearanceNotices.js';
import { PROBATION_REVIEW_SOURCE, raiseProbationReview, resolveProbationReview } from '../departureNotices.js';
import { readMemberStanding } from '../caseAccess.js';
import { V15_APPEAL_SELECT, fileV15AppealCase, type V15AppealRow } from '../banAppealCases.js';
import { clearanceFloorMs } from '../clearanceLapse.js';
import {
    CLEARANCE_FLOOR_EARLIEST_MS, CLEARANCE_REVIEW_DUE_MONTHS, CLEARANCE_REVIEWED_LEVEL, addMonthsUtc, clearanceAnchorMs, isClearanceReviewDue,
} from '../../clearanceLapse.js';
import { withCronClaim } from '../../cronLock.js';
import { TRANSFER_POST_LOOKBACK_MS, TRANSFER_POST_STALE_MS, releaseStrandedTransferPosts } from '../transfers.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.peopleOps' });

/** Cases closed per tick (the next tick takes the rest). */
export const PEOPLE_OPS_SWEEP_BATCH = 500;
/** One keyset page of open appeals, and the runaway backstop on pages per org chunk and state. */
const APPEAL_PAGE = 500;
const APPEAL_MAX_PAGES = 20;
const JOB = 'people_ops_daily';

/** The v15 owed row a ban appeal raised (api/actions/bans.ts notifyBanReviewers: source `ban`, the appeal id). */
export const BAN_APPEAL_NOTICE_SOURCE = 'ban';
/** The resolve reason, stored as `system:expired`. */
export const BAN_ENDED_RESOLVE = Object.freeze({ by: 'system' as const, reason: 'expired' });
/** The close's words: the case's reason, and its log line (no name, no date). */
export const BAN_ENDED_WORDS = Object.freeze({
    reason: 'The ban ended.',
    line: 'Closed: the ban ended, so there was nothing left to appeal.',
});

/** The two open outcomes a ban appeal can be in (lib/db/hrCases.ts isOpen). */
const OPEN_STATES = [null, 'referred_command'] as const;
type OpenState = typeof OPEN_STATES[number];

/** Open sanction rows taken up per tick, oldest first (the next tick takes the rest). */
export const SANCTION_RESUME_BATCH = 200;
/** A due row's claim older than this belongs to a run that died mid-write: it is given back. */
export const SANCTION_CLAIM_STALE_MS = 15 * 60_000;

/** The review half's claim (a cron_locks lease name): see the file comment, half 3. */
export const CLEARANCE_REVIEW_CLAIM = 'people_ops_clearance_review';
const REVIEW_CLAIM_HOLD_SECONDS = 600;
/** Reviews raised per tick (the next tick takes the rest). */
export const CLEARANCE_REVIEW_BATCH = 200;
const HOLDER_PAGE = 500;
const HOLDER_MAX_PAGES = 20;

/** The probation half's claim (a cron_locks lease name): see the file comment, half 5. */
export const PROBATION_REVIEW_CLAIM = 'people_ops_probation_review';
/** Probation reviews raised per tick (the next tick takes the rest). */
export const PROBATION_REVIEW_BATCH = 200;
/** One keyset page of due tracks, and the runaway backstop on pages per org chunk. */
const TRACK_PAGE = 500;
const TRACK_MAX_PAGES = 20;

/** Case-less appeals given their case per tick (the next tick takes the rest). */
export const APPEAL_CASE_BATCH = 200;

export interface PeopleOpsDailyResult {
    /** Case-less appeals this run gave their case (half 0). */
    filed: number;
    closed: number;
    /** Open sanction rows this run moved on (carried out, owed instead, or their desk told). */
    resumed: number;
    /** Clearance reviews this run raised (told, or reaching nobody). */
    reviews: number;
    /** Probation reviews this run raised (told, or reaching nobody). */
    probations: number;
    /** Transfer posts that died after their claim, given back to People Ops (half 6). */
    transfers: number;
    logged: number;
    failed: boolean;
}

interface AppealCaseRow { id: string; organization_id: string; ban_id: number | null }
interface BanRow { id: number; organization_id: string; lifted_at: string | null; expires_at: string | null }

/** Did this ban end by `nowMs`: lifted, or past its end. */
export const banEnded = (ban: Pick<BanRow, 'lifted_at' | 'expires_at'>, nowMs: number): boolean =>
    ban.lifted_at !== null
    || (ban.expires_at !== null && Number.isFinite(Date.parse(ban.expires_at)) && Date.parse(ban.expires_at) <= nowMs);

/** Open ban-appeal cases of these orgs in one state, one keyset page after `after`. */
function openAppealsPage(orgIds: readonly string[], state: OpenState, after: string | null) {
    let q = supabase.from('hr_applications')
        .select('id, organization_id, ban_id')
        .eq('kind', 'ban_appeal')
        .in('organization_id', [...orgIds]);
    q = state === null ? q.is('outcome', null) : q.eq('outcome', state);
    if (after !== null) q = q.gt('id', after);
    return q.order('id', { ascending: true }).limit(APPEAL_PAGE);
}

/** Any open ban appeal at all? The org listing is paid for only when there is. */
async function anyOpenAppeal(): Promise<boolean | null> {
    for (const state of OPEN_STATES) {
        const base = supabase.from('hr_applications').select('id').eq('kind', 'ban_appeal');
        const { data, error } = await (state === null ? base.is('outcome', null) : base.eq('outcome', state)).limit(1);
        if (error) { log.warn('people ops daily: open ban appeals could not be read', { code: error.code }); return null; }
        if (((data ?? []) as unknown[]).length > 0) return true;
    }
    return false;
}

/** Every open ban appeal of these orgs in one state, keyset-paged to an EMPTY page (a short page is not the end). */
async function readOpenAppeals(orgIds: readonly string[], state: OpenState): Promise<AppealCaseRow[] | null> {
    const out: AppealCaseRow[] = [];
    let after: string | null = null;
    for (let page = 0; page < APPEAL_MAX_PAGES; page++) {
        const { data, error } = await openAppealsPage(orgIds, state, after);
        if (error) { log.warn('people ops daily: open ban appeals could not be read', { code: error.code }); return null; }
        const rows = (data ?? []) as AppealCaseRow[];
        if (rows.length === 0) return out;
        out.push(...rows);
        after = rows[rows.length - 1].id;
    }
    log.warn('people ops daily: more open ban appeals than one tick reads; the rest wait', { pages: APPEAL_MAX_PAGES });
    return out;
}

/** The bans these cases name, read once; a ban in another org than its case is never matched. */
async function bansOf(cases: readonly AppealCaseRow[]): Promise<Map<string, BanRow> | null> {
    const ids = [...new Set(cases.map((c) => c.ban_id).filter((id): id is number => typeof id === 'number'))].sort((a, b) => a - b);
    const orgs = [...new Set(cases.map((c) => c.organization_id))];
    const out = new Map<string, BanRow>();
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('organization_bans')
            .select('id, organization_id, lifted_at, expires_at')
            .in('id', chunk)
            .in('organization_id', orgs)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) { log.warn('people ops daily: the appeals\' bans could not be read', { code: error.code }); return null; }
        for (const b of (data ?? []) as BanRow[]) out.set(`${b.organization_id}\u0000${b.id}`, b);
    }
    return out;
}

/** The winner's follow-through for one closed case. Never throws; a failure is logged and reported. */
async function followThrough(organizationId: string, caseId: string): Promise<boolean> {
    let ok = true;
    const { error: lineError } = await supabase.from('hr_application_logs').insert({
        organization_id: organizationId,
        application_id: caseId,
        user_id: null,
        action_type: 'system',
        message: BAN_ENDED_WORDS.line,
        entry_kind: 'system',
        internal: true,
    });
    if (lineError) { log.warn('people ops daily: a closed case\'s line was not written', { organizationId, code: lineError.code }); ok = false; }
    try {
        const { data: appeals, error } = await supabase.from('organization_ban_appeals')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('case_id', caseId)
            .order('id', { ascending: true })
            .limit(10);
        if (error) throw new Error(error.code ?? 'appeal read failed');
        for (const a of (appeals ?? []) as Array<{ id: number }>) {
            await resolveNotifications({
                organizationId, source: BAN_APPEAL_NOTICE_SOURCE, sourceId: String(a.id), resolvedBy: BAN_ENDED_RESOLVE, scope: 'group',
            });
        }
        await resolveCaseOwedWork(organizationId, caseId, BAN_ENDED_RESOLVE);
    } catch (e) {
        log.warn('people ops daily: a closed case\'s owed work was not resolved', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        ok = false;
    }
    return ok;
}

/** Half 0: each case-less appeal of a gated org gets its case once. The cases THIS run filed, per org. */
async function fileCaselessAppeals(nowMs: number): Promise<{ byOrg: Map<string, number>; failed: boolean }> {
    const byOrg = new Map<string, number>();
    const { data: probe, error: probeError } = await supabase.from('organization_ban_appeals').select('id').is('case_id', null).limit(1);
    if (probeError) { log.warn('people ops daily: case-less appeals could not be read', { code: probeError.code }); return { byOrg, failed: true }; }
    if (((probe ?? []) as unknown[]).length === 0) return { byOrg, failed: false };
    let orgs: string[];
    try {
        orgs = await listModuleOrgs(null, nowMs);
    } catch (e) {
        log.warn('people ops daily: the orgs could not be judged; no appeal filed', { kind: e instanceof Error ? e.name : typeof e });
        return { byOrg, failed: true };
    }
    let failed = false;
    let budget = APPEAL_CASE_BATCH;
    for (const chunk of chunksOf(orgs)) {
        if (budget <= 0) break;
        const { data, error } = await supabase.from('organization_ban_appeals')
            .select(V15_APPEAL_SELECT)
            .in('organization_id', chunk)
            .is('case_id', null)
            .order('id', { ascending: true })
            .limit(budget);
        if (error) { log.warn('people ops daily: case-less appeals could not be read', { code: error.code }); failed = true; continue; }
        const rows = (data ?? []) as V15AppealRow[];
        budget -= rows.length;
        for (const a of rows) {
            try {
                if ((await fileV15AppealCase(a)) === 'filed') byOrg.set(a.organization_id, (byOrg.get(a.organization_id) ?? 0) + 1);
            } catch (e) {
                failed = true;
                log.warn('people ops daily: an appeal\'s case was not filed', { organizationId: a.organization_id, kind: e instanceof Error ? e.name : typeof e });
            }
        }
    }
    // One id-less signal per org: a ban appeal is Restricted, so its id never rides.
    for (const organizationId of byOrg.keys()) void broadcastToOrg(organizationId, 'hr_update', { kind: 'case' });
    return { byOrg, failed };
}

/** Half 1: close the open ban appeals whose ban ended. The cases THIS run closed, per org. */
async function closeAppealsWhoseBanEnded(nowMs: number, nowIso: string): Promise<{ byOrg: Map<string, number>; failed: boolean }> {
    const byOrg = new Map<string, number>();
    const any = await anyOpenAppeal();
    if (any === null) return { byOrg, failed: true };
    if (!any) return { byOrg, failed: false };

    let orgs: string[];
    try {
        orgs = await listModuleOrgs(null, nowMs);
    } catch (e) {
        log.warn('people ops daily: the orgs could not be judged; nothing closed', { kind: e instanceof Error ? e.name : typeof e });
        return { byOrg, failed: true };
    }

    let failed = false;
    let budget = PEOPLE_OPS_SWEEP_BATCH;
    for (const state of OPEN_STATES) {
        const read: AppealCaseRow[] = [];
        for (const chunk of chunksOf(orgs)) {
            const rows = await readOpenAppeals(chunk, state);
            if (rows === null) { failed = true; continue; }
            read.push(...rows);
        }
        if (read.length === 0) continue;
        const bans = await bansOf(read);
        if (bans === null) { failed = true; continue; }
        const due = read.filter((c) => {
            if (typeof c.ban_id !== 'number') return false;
            const ban = bans.get(`${c.organization_id}\u0000${c.ban_id}`);
            return ban !== undefined && banEnded(ban, nowMs);
        }).slice(0, Math.max(0, budget));
        budget -= due.length;
        const dueByOrg = new Map<string, string[]>();
        for (const c of due) dueByOrg.set(c.organization_id, [...(dueByOrg.get(c.organization_id) ?? []), c.id]);
        for (const [organizationId, ids] of dueByOrg) {
            for (const chunk of chunksOf(ids)) {
                // The claim: still a ban appeal, still in the outcome it was read in. Only the rows flipped here are ours.
                const claim = supabase.from('hr_applications')
                    .update({
                        outcome: 'closed', outcome_reason: BAN_ENDED_WORDS.reason, decided_by: null, decided_at: nowIso, updated_at: nowIso,
                    })
                    .eq('organization_id', organizationId)
                    .eq('kind', 'ban_appeal')
                    .in('id', chunk);
                const { data: won, error: claimError } = await (state === null ? claim.is('outcome', null) : claim.eq('outcome', state)).select('id');
                if (claimError) { log.warn('people ops daily: a claim failed', { organizationId, code: claimError.code }); failed = true; continue; }
                const closed = ((won ?? []) as Array<{ id: string }>).map((r) => r.id);
                for (const caseId of closed) if (!(await followThrough(organizationId, caseId))) failed = true;
                if (closed.length > 0) byOrg.set(organizationId, (byOrg.get(organizationId) ?? 0) + closed.length);
            }
        }
        if (budget <= 0) break;
    }
    // One id-less signal per org: a ban appeal is Restricted, so its id never rides (hrCases.ts caseChanged's rule).
    for (const organizationId of byOrg.keys()) void broadcastToOrg(organizationId, 'hr_update', { kind: 'case' });
    return { byOrg, failed };
}

/** The open sanction rows of these orgs a retry takes up, in one state, oldest first. */
function openSanctionsPage(orgIds: readonly string[] | null, state: 'due' | 'owed', limit: number) {
    let q = supabase.from('sanction_actions').select('id, organization_id').eq('state', state).is('notified_at', null);
    if (orgIds !== null) q = q.in('organization_id', [...orgIds]);
    if (state === 'due') q = q.in('kind', [...APP_CARRIED_KINDS]).is('transfer_case_id', null);
    return q.order('updated_at', { ascending: true }).order('id', { ascending: true }).limit(limit);
}

/** Half 2: take the tracker's open work up again. The rows THIS run moved on, per org. */
async function resumeOpenSanctions(nowMs: number): Promise<{ byOrg: Map<string, number>; failed: boolean }> {
    const byOrg = new Map<string, number>();
    const staleIso = new Date(nowMs - SANCTION_CLAIM_STALE_MS).toISOString();
    // Any open row at all (a stale claim included)? The org listing is paid for only when there is.
    let any = false;
    for (const probe of [
        openSanctionsPage(null, 'due', 1),
        openSanctionsPage(null, 'owed', 1),
        supabase.from('sanction_actions').select('id').eq('state', 'due').lt('notified_at', staleIso).limit(1),
    ]) {
        const { data, error } = await probe;
        if (error) { log.warn('people ops daily: open sanctions could not be read', { code: error.code }); return { byOrg, failed: true }; }
        if (((data ?? []) as unknown[]).length > 0) { any = true; break; }
    }
    if (!any) return { byOrg, failed: false };

    let orgs: string[];
    try {
        orgs = await listModuleOrgs(null, nowMs);
    } catch (e) {
        log.warn('people ops daily: the orgs could not be judged; no sanction taken up', { kind: e instanceof Error ? e.name : typeof e });
        return { byOrg, failed: true };
    }

    let failed = false;
    let budget = SANCTION_RESUME_BATCH;
    for (const chunk of chunksOf(orgs)) {
        // A claim nobody gave back: its run died between the claim and the answer. Given back on the claim's own age.
        const { error: staleError } = await supabase.from('sanction_actions')
            .update({ notified_at: null })
            .in('organization_id', [...chunk])
            .eq('state', 'due')
            .lt('notified_at', staleIso)
            .select('id');
        if (staleError) { log.warn('people ops daily: stale sanction claims were not given back', { code: staleError.code }); failed = true; }
        for (const state of ['due', 'owed'] as const) {
            if (budget <= 0) break;
            const { data, error } = await openSanctionsPage(chunk, state, budget);
            if (error) { log.warn('people ops daily: open sanctions could not be read', { code: error.code }); failed = true; continue; }
            const rows = (data ?? []) as Array<{ id: string; organization_id: string }>;
            budget -= rows.length;
            for (const r of rows) {
                if (await resumeSanction(r.organization_id, r.id)) byOrg.set(r.organization_id, (byOrg.get(r.organization_id) ?? 0) + 1);
            }
        }
        if (budget <= 0) break;
    }
    return { byOrg, failed };
}

interface HolderRow { id: number; organization_id: string; clearance_reviewed_at: string | null }

async function readReviewedHolders(orgIds: readonly string[]): Promise<HolderRow[] | null> {
    const { data: rungs, error } = await supabase.from('security_clearances')
        .select('id')
        .in('organization_id', [...orgIds])
        .gte('level', CLEARANCE_REVIEWED_LEVEL)
        .order('id', { ascending: true })
        .limit(1000);
    if (error) { log.warn('people ops daily: the clearance ladders could not be read', { code: error.code }); return null; }
    const rungIds = ((rungs ?? []) as Array<{ id: number }>).map((r) => r.id);
    if (rungIds.length >= 1000) { log.warn('people ops daily: more reviewed clearance levels than one read holds; the orgs wait', { orgs: orgIds.length }); return null; }
    const out: HolderRow[] = [];
    for (const ids of chunksOf(rungIds)) {
        let after: number | null = null;
        for (let page = 0; ; page++) {
            if (page >= HOLDER_MAX_PAGES) { log.warn('people ops daily: more L4+ holders than one tick reads; the rest wait', { pages: HOLDER_MAX_PAGES }); break; }
            let q = supabase.from('users')
                .select('id, organization_id, clearance_reviewed_at')
                .in('organization_id', [...orgIds])
                .in('clearance_level_id', ids)
                .is('deleted_at', null)
                .is('departed_at', null);
            if (after !== null) q = q.gt('id', after);
            const { data, error: readError } = await q.order('id', { ascending: true }).limit(HOLDER_PAGE);
            if (readError) { log.warn('people ops daily: the clearance holders could not be read', { code: readError.code }); return null; }
            const rows = (data ?? []) as HolderRow[];
            if (rows.length === 0) break;
            out.push(...rows);
            after = rows[rows.length - 1].id;
        }
    }
    return out;
}

/** Was a review raised for this member since its anchor (open or answered)? Strict: a failed read is null. */
async function raisedSince(organizationId: string, memberId: number, anchorMs: number, source: string = CLEARANCE_REVIEW_SOURCE, sourceId: string = String(memberId)): Promise<boolean | null> {
    const { data, error } = await supabase.from('notifications')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('source', source)
        .eq('source_id', sourceId)
        .eq('kind', 'action')
        .gte('created_at', new Date(anchorMs).toISOString())
        .order('id', { ascending: true })
        .limit(1);
    if (error) { log.warn('people ops daily: the raised reviews could not be read', { organizationId, code: error.code }); return null; }
    return ((data ?? []) as unknown[]).length > 0;
}

/** Half 3: raise the due clearance reviews, under the fail-closed claim. The members THIS run raised, per org and outcome. */
async function raiseDueClearanceReviews(nowMs: number): Promise<{ told: Map<string, number>; toldNobody: Map<string, number>; failed: boolean }> {
    const told = new Map<string, number>();
    const toldNobody = new Map<string, number>();
    // Nothing is due before 11 months after the earliest floor: no read at all through release's first year.
    if (nowMs < addMonthsUtc(CLEARANCE_FLOOR_EARLIEST_MS, CLEARANCE_REVIEW_DUE_MONTHS)) return { told, toldNobody, failed: false };
    let failed = false;
    const claim = await withCronClaim(CLEARANCE_REVIEW_CLAIM, REVIEW_CLAIM_HOLD_SECONDS, async () => {
        let orgs: string[];
        let peopleOpsOn: Set<string>;
        try {
            orgs = await listModuleOrgs(null, nowMs);
            peopleOpsOn = new Set(await listModuleOrgs('hr', nowMs));
        } catch (e) {
            log.warn('people ops daily: the orgs could not be judged; no review raised', { kind: e instanceof Error ? e.name : typeof e });
            failed = true;
            return;
        }
        let budget = CLEARANCE_REVIEW_BATCH;
        for (const chunk of chunksOf(orgs)) {
            if (budget <= 0) break;
            const holders = await readReviewedHolders(chunk);
            if (holders === null) { failed = true; continue; }
            for (const h of holders) {
                if (budget <= 0) break;
                const floor = h.clearance_reviewed_at === null ? await clearanceFloorMs(h.organization_id) : CLEARANCE_FLOOR_EARLIEST_MS;
                if (!isClearanceReviewDue(CLEARANCE_REVIEWED_LEVEL, h.clearance_reviewed_at, floor, nowMs)) continue;
                const since = await raisedSince(h.organization_id, h.id, clearanceAnchorMs(h.clearance_reviewed_at, floor));
                if (since === null) { failed = true; continue; }
                if (since) continue;
                budget--;
                try {
                    const reached = await raiseClearanceReview(h.organization_id, h.id, peopleOpsOn.has(h.organization_id) ? 'people_ops' : 'clearance_writers');
                    const into = reached > 0 ? told : toldNobody;
                    into.set(h.organization_id, (into.get(h.organization_id) ?? 0) + 1);
                } catch (e) {
                    log.warn('people ops daily: a clearance review was not raised', { organizationId: h.organization_id, kind: e instanceof Error ? e.name : typeof e });
                    failed = true;
                }
            }
        }
    });
    if (claim === 'unavailable') failed = true;
    return { told, toldNobody, failed };
}

interface DueTrackRow { id: string; organization_id: string; user_id: number; ends_at: string; extended_at: string | null }

/** Half 5's read: the started tracks with no verdict whose end has passed, in these orgs, keyset by id. A failed read is null. */
async function readDueTracks(orgIds: readonly string[], nowIso: string): Promise<DueTrackRow[] | null> {
    const out: DueTrackRow[] = [];
    let after: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= TRACK_MAX_PAGES) { log.warn('people ops daily: more ended probations than one tick reads; the rest wait', { pages: TRACK_MAX_PAGES }); break; }
        let q = supabase.from('hr_onboarding_tracks')
            .select('id, organization_id, user_id, ends_at, extended_at')
            .in('organization_id', [...orgIds])
            .is('verdict', null)
            .not('started_at', 'is', null)
            .lte('ends_at', nowIso);
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(TRACK_PAGE);
        if (error) { log.warn('people ops daily: the ended probations could not be read', { code: error.code }); return null; }
        const rows = (data ?? []) as DueTrackRow[];
        if (rows.length === 0) break;
        out.push(...rows);
        if (rows.length < TRACK_PAGE) break;
        after = rows[rows.length - 1].id;
    }
    return out;
}

/** After a raise: is the track still open and past its end? A verdict or an end moved on meanwhile is no. Strict: throws. */
async function stillDue(organizationId: string, trackId: string, nowMs: number): Promise<boolean> {
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .select('id, verdict, ends_at')
        .eq('organization_id', organizationId)
        .eq('id', trackId)
        .maybeSingle();
    if (error) throw new Error(`people ops daily: ${error.code ?? 'track read failed'}`);
    const row = data as { verdict: string | null; ends_at: string | null } | null;
    return !!row && row.verdict === null && row.ends_at !== null && Date.parse(row.ends_at) <= nowMs;
}

/** Half 5: raise the owed probation decisions, under the fail-closed claim. The tracks THIS run raised, per org and outcome. */
async function raiseDueProbationReviews(nowMs: number): Promise<{ told: Map<string, number>; toldNobody: Map<string, number>; failed: boolean }> {
    const told = new Map<string, number>();
    const toldNobody = new Map<string, number>();
    const nowIso = new Date(nowMs).toISOString();
    let failed = false;
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('hr', nowMs);
    } catch (e) {
        log.warn('people ops daily: the orgs could not be judged; no probation review raised', { kind: e instanceof Error ? e.name : typeof e });
        return { told, toldNobody, failed: true };
    }
    // The ended probations are read first: with none, there is nothing to raise and no claim is asked for.
    const due: DueTrackRow[] = [];
    for (const chunk of chunksOf(orgs)) {
        const tracks = await readDueTracks(chunk, nowIso);
        if (tracks === null) { failed = true; continue; }
        due.push(...tracks);
    }
    if (due.length === 0) return { told, toldNobody, failed };
    const claim = await withCronClaim(PROBATION_REVIEW_CLAIM, REVIEW_CLAIM_HOLD_SECONDS, async () => {
        let budget = PROBATION_REVIEW_BATCH;
        for (const t of due) {
            if (budget <= 0) break;
            try {
                const since = await raisedSince(t.organization_id, t.user_id, Date.parse(t.ends_at), PROBATION_REVIEW_SOURCE, t.id);
                if (since === null) { failed = true; continue; }
                if (since) continue;
                const standing = await readMemberStanding(t.organization_id, t.user_id);
                if (standing.isClient || standing.departed) continue;
                budget--;
                const reached = await raiseProbationReview(t.organization_id, { id: t.id, user_id: t.user_id, extended_at: t.extended_at });
                if (!(await stillDue(t.organization_id, t.id, nowMs))) {
                    await resolveProbationReview(t.organization_id, t.id, { by: 'system', reason: 'closed' });
                    continue;
                }
                const into = reached > 0 ? told : toldNobody;
                into.set(t.organization_id, (into.get(t.organization_id) ?? 0) + 1);
            } catch (e) {
                log.warn('people ops daily: a probation review was not raised', { organizationId: t.organization_id, kind: e instanceof Error ? e.name : typeof e });
                failed = true;
            }
        }
    });
    if (claim === 'unavailable') failed = true;
    return { told, toldNobody, failed };
}

/** Half 6: a transfer post that died after its claim, given back (see the file comment). */
async function releaseStrandedPosts(nowMs: number): Promise<{ byOrg: Map<string, number>; failed: boolean }> {
    // Any posted transfer in the window at all? The org listing is paid for only when there is.
    const { data, error } = await supabase.from('hr_applications').select('id')
        .eq('kind', 'transfer')
        .eq('outcome', 'posted')
        .lt('decided_at', new Date(nowMs - TRANSFER_POST_STALE_MS).toISOString())
        .gte('decided_at', new Date(nowMs - TRANSFER_POST_LOOKBACK_MS).toISOString())
        .limit(1);
    if (error) { log.warn('people ops daily: posted transfers could not be read', { code: error.code }); return { byOrg: new Map(), failed: true }; }
    if (((data ?? []) as unknown[]).length === 0) return { byOrg: new Map(), failed: false };
    let orgs: string[];
    try {
        orgs = await listModuleOrgs(null, nowMs);
    } catch (e) {
        log.warn('people ops daily: the orgs could not be judged; no transfer given back', { kind: e instanceof Error ? e.name : typeof e });
        return { byOrg: new Map(), failed: true };
    }
    return releaseStrandedTransferPosts(orgs, nowMs);
}

/** The people_ops_daily cron body (see the file comment). Never throws. */
export async function runPeopleOpsDaily(nowMs: number = Date.now()): Promise<PeopleOpsDailyResult> {
    const nowIso = new Date(nowMs).toISOString();
    const result: PeopleOpsDailyResult = { filed: 0, closed: 0, resumed: 0, reviews: 0, probations: 0, transfers: 0, logged: 0, failed: false };
    const lines: SweepLogEntry[] = [];
    try {
        const { byOrg, failed } = await fileCaselessAppeals(nowMs);
        if (failed) result.failed = true;
        for (const [organizationId, count] of byOrg) {
            result.filed += count;
            lines.push({ organizationId, job: JOB, subject: 'ban_appeal_case', recordId: null, outcome: 'advanced', count });
        }
    } catch (e) {
        result.failed = true;
        log.warn('people ops daily: the case-less appeal half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try {
        const { byOrg, failed } = await closeAppealsWhoseBanEnded(nowMs, nowIso);
        if (failed) result.failed = true;
        for (const [organizationId, count] of byOrg) {
            result.closed += count;
            lines.push({ organizationId, job: JOB, subject: 'ban_appeal', recordId: null, outcome: 'expired', count });
        }
    } catch (e) {
        result.failed = true;
        log.warn('people ops daily: the appeal half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try {
        const { byOrg, failed } = await resumeOpenSanctions(nowMs);
        if (failed) result.failed = true;
        for (const [organizationId, count] of byOrg) {
            result.resumed += count;
            lines.push({ organizationId, job: JOB, subject: 'sanction_action', recordId: null, outcome: 'advanced', count });
        }
    } catch (e) {
        result.failed = true;
        log.warn('people ops daily: the sanction half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try {
        const { told, toldNobody, failed } = await raiseDueClearanceReviews(nowMs);
        if (failed) result.failed = true;
        for (const [outcome, byOrg] of [['told', told], ['told_nobody', toldNobody]] as const) {
            for (const [organizationId, count] of byOrg) {
                result.reviews += count;
                lines.push({ organizationId, job: JOB, subject: 'clearance_review', recordId: null, outcome, count });
            }
        }
    } catch (e) {
        result.failed = true;
        log.warn('people ops daily: the clearance review half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try {
        const { told, toldNobody, failed } = await raiseDueProbationReviews(nowMs);
        if (failed) result.failed = true;
        for (const [outcome, byOrg] of [['told', told], ['told_nobody', toldNobody]] as const) {
            for (const [organizationId, count] of byOrg) {
                result.probations += count;
                lines.push({ organizationId, job: JOB, subject: 'probation_review', recordId: null, outcome, count });
            }
        }
    } catch (e) {
        result.failed = true;
        log.warn('people ops daily: the probation review half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try {
        const { byOrg, failed } = await releaseStrandedPosts(nowMs);
        if (failed) result.failed = true;
        for (const [organizationId, count] of byOrg) {
            result.transfers += count;
            // Flagged: the case is back with a person (People Ops' post), never moved on by the sweep.
            lines.push({ organizationId, job: JOB, subject: 'transfer_post', recordId: null, outcome: 'flagged', count });
        }
    } catch (e) {
        result.failed = true;
        log.warn('people ops daily: the transfer half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    try { result.logged = (await recordSweepActions(lines)).written; } catch { result.failed = true; }
    return result;
}
