// The comms_lapse job; orders that ran out, and leases nobody renewed.
//
// Every minute (lib/cronJobs.ts `comms_lapse`, run under the scheduler's lease in server.ts). The lease FAILS
// OPEN, so two replicas can run one tick: every transition is a claim-first conditional UPDATE — the
// state flips only `WHERE state = 'open'` and the expiry has passed, `.select()` returns the rows THIS
// run flipped, and only those are resolved, counted and logged. A second replica's identical UPDATE
// matches nothing and tells nobody.
//
//   1. Up to COMMS_LAPSE_BATCH open orders past their expiry, oldest first, are claimed `lapsed`.
//   2. An ask among them is owed work: its bell row resolves `system:expired` (the member's answer
//      and a newer order are the other two).
//   3. One sweep-log count line per org (`lapsed`, subject `comms_moves`) — a count, never an order id.
//   4. Leases past their expiry are deleted.
//   5. The third half: the minute pass (lib/commsCut.ts runNetChecks), every org with a LiveKit, from LiveKit's
//      own list of who is in each room. Anyone there with no live lease who no longer holds the net goes: the
//      client that never reported one, the walker-back on a saved token, the removal that failed. A count line per
//      org, subject `comms_net_check`: `pruned`, `failed`, `deferred` (no new outcome, 009's CHECK refuses one).
// Lapsing decides nothing for an org, so it runs for every org. Each half is independent: one failing
// does not stop the others, and nothing here throws.
//
// Retention is platform_daily's: lib/db/sweeps/retention.ts pruneCommsRecords.

import { supabase } from '../common.js';
import { resolveNotifications } from '../notifications.js';
import { chunksOf } from '../exactReads.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';
import { recordSweepActions } from './log.js';
import { runNetChecks } from '../../commsCut.js';
import { logComms, type CommsLogEntry } from '../commsLog.js';
import type { VoiceListen } from '../../../types.js';
import { applyMinuteDue, commsMoveLapseDue, voiceLeaseLapseDue, type MinuteDueAnswer } from './minuteDue.js';

const log = baseLog.child({ module: 'db.sweeps.comms' });

/** Orders claimed per tick (the next tick takes the rest). */
export const COMMS_LAPSE_BATCH = 500;
const JOB = 'comms_lapse';

export interface CommsLapseResult {
    /** Orders THIS run claimed `lapsed`. */
    lapsed: number;
    /** Asks among them whose bell rows were resolved. */
    resolved: number;
    /** Leases deleted. */
    leasesDeleted: number;
    /** Sweep-log lines written. */
    logged: number;
    /** Occupants the minute pass took out of a room they no longer hold. */
    netChecksRemoved: number;
    /** A half could not run (logged); the next tick retries. */
    failed: boolean;
}

/** Claim the open orders past their expiry; returns only the rows this run flipped. */
type ClaimedOrder = { id: string; organization_id: string; outcome: string; room: string; net_name: string; actor_id: number | null; target_user_id: number };

async function lapseOrders(nowMs: number): Promise<{ claimed: ClaimedOrder[]; failed: boolean }> {
    const nowIso = new Date(nowMs).toISOString();
    // commsMoveLapseDue: open, past its expiry (the definition the minute's due question asks too, lib/db/sweeps/minuteDue.ts).
    const { data, error } = await applyMinuteDue(supabase.from('comms_moves')
        .select('id'), commsMoveLapseDue(nowMs))
        .order('expires_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(COMMS_LAPSE_BATCH);
    if (error) {
        if (error.code !== '42P01') log.warn('comms lapse: candidates could not be read', { code: error.code });
        return { claimed: [], failed: error.code !== '42P01' };
    }
    const ids = ((data ?? []) as Array<{ id: string }>).map(r => r.id);
    const claimed: ClaimedOrder[] = [];
    let failed = false;
    for (const chunk of chunksOf(ids)) {
        const { data: flipped, error: claimError } = await applyMinuteDue(supabase.from('comms_moves')
            .update({ state: 'lapsed', answered_at: nowIso })
            .in('id', chunk), commsMoveLapseDue(nowMs))
            .select('id, organization_id, outcome, room, net_name, actor_id, target_user_id');
        if (claimError) {
            log.warn('comms lapse: a claim failed', { code: claimError.code });
            failed = true;
            continue;
        }
        claimed.push(...((flipped ?? []) as ClaimedOrder[]));
    }
    return { claimed, failed };
}

type LapsedLease = { user_id: number; organization_id: string; room: string; listen: VoiceListen };

/** Delete every lease past its expiry. Returns the rows that went (the log's `lapsed` lines; no sweep-log line: a lease is presence). */
async function deleteLapsedLeases(nowMs: number): Promise<{ deleted: LapsedLease[]; failed: boolean }> {
    // voiceLeaseLapseDue: past its expiry (the definition the minute's due question asks too).
    const { data, error } = await applyMinuteDue(supabase.from('comms_voice_leases')
        .delete(), voiceLeaseLapseDue(nowMs))
        .select('user_id, organization_id, room, listen');
    if (error) {
        if (error.code !== '42P01') log.warn('comms lapse: lapsed leases could not be deleted', { code: error.code });
        return { deleted: [], failed: error.code !== '42P01' };
    }
    return { deleted: (data ?? []) as LapsedLease[], failed: false };
}

/**
 * What this run did, as the log's lines. An order nobody answered is `lapsed` with its actor; a radio that stopped reporting is
 * `lapsed` with none ("shown off voice"), one line per net the member was on. Only the rows THIS run claimed or deleted, so a second
 * replica writes nothing. Never throws (logComms never does).
 */
async function logLapses(orders: readonly ClaimedOrder[], leases: readonly LapsedLease[], nowMs: number): Promise<void> {
    const byOrg = new Map<string, CommsLogEntry[]>();
    const add = (org: string, e: CommsLogEntry) => { const list = byOrg.get(org) ?? []; list.push(e); byOrg.set(org, list); };
    for (const o of orders) add(o.organization_id, { kind: 'lapsed', room: o.room, netName: o.net_name, actorId: o.actor_id, subjectId: o.target_user_id });
    for (const l of leases) add(l.organization_id, { kind: 'lapsed', room: l.room, subjectId: l.user_id });
    for (const [org, entries] of byOrg) await logComms(org, entries, nowMs);
}

/**
 * The comms_lapse cron body (see the file comment). Never throws. `due`: the minute's due answer (lib/db/sweeps/minuteDue.ts,
 * read at `nowMs`): a half whose table it answered idle (no order past its expiry, no lease past its own) is not read, as its
 * read would have found nothing; absent, or not answered, both halves read. The net checks run every call.
 */
export async function runCommsLapse(nowMs: number = Date.now(), due?: Pick<MinuteDueAnswer, 'mayHave'>): Promise<CommsLapseResult> {
    let resolved = 0;
    let logged = 0;
    let failed = false;
    let lapsed = 0;
    let claimedOrders: ClaimedOrder[] = [];
    try {
        const orders = due && !due.mayHave('comms_moves') ? { claimed: [], failed: false } : await lapseOrders(nowMs);
        if (orders.failed) failed = true;
        lapsed = orders.claimed.length;
        claimedOrders = orders.claimed;
        // Only the winner resolves: these are the rows this run flipped.
        for (const r of orders.claimed) {
            if (r.outcome !== 'asked') continue;
            try {
                resolved += await resolveNotifications({
                    organizationId: r.organization_id, source: 'comms_move', sourceId: r.id,
                    resolvedBy: { by: 'system', reason: 'expired' }, scope: 'group',
                }) > 0 ? 1 : 0;
            } catch (e) {
                failed = true;
                log.warn('comms lapse: an ask could not be resolved', { organizationId: r.organization_id, kind: e instanceof Error ? e.name : typeof e });
            }
        }
        const byOrg: Record<string, number> = {};
        for (const r of orders.claimed) byOrg[r.organization_id] = (byOrg[r.organization_id] ?? 0) + 1;
        const lines: SweepLogEntry[] = Object.entries(byOrg).map(([organizationId, count]) => ({
            organizationId, job: JOB, subject: 'comms_moves', recordId: null, outcome: 'lapsed', count,
        }));
        logged = (await recordSweepActions(lines)).written;
    } catch (e) {
        failed = true;
        log.warn('comms lapse: the orders half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    let leasesDeleted = 0;
    let deletedLeases: LapsedLease[] = [];
    try {
        const leases = due && !due.mayHave('comms_voice_leases') ? { deleted: [], failed: false } : await deleteLapsedLeases(nowMs);
        leasesDeleted = leases.deleted.length;
        deletedLeases = leases.deleted;
        failed = failed || leases.failed;
    } catch (e) {
        failed = true;
        log.warn('comms lapse: the leases half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    await logLapses(claimedOrders, deletedLeases, nowMs);
    let netChecksRemoved = 0;
    try {
        const pass = await runNetChecks(nowMs);
        netChecksRemoved = pass.removed;
        failed = failed || pass.failed;
        const lines: SweepLogEntry[] = pass.lines.map((l) => ({
            organizationId: l.organizationId, job: JOB, subject: 'comms_net_check', recordId: null, outcome: l.outcome, count: l.count,
        }));
        logged += (await recordSweepActions(lines)).written;
    } catch (e) {
        failed = true;
        log.warn('comms lapse: the net checks half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    return { lapsed, resolved, leasesDeleted, logged, netChecksRemoved, failed };
}
