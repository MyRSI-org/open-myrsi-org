// The nightly treasury drift check (lib/cronJobs.ts `finance_drift`, run under withCronLease in server.ts).
//
// For every org the Finances switch is on in, read uncached, and that is neither suspended nor locked over its member cap
// (listModuleOrgs('finances'); the function answers one jsonb, never a row set), until a page comes back short. The function
// locks the page, sums it in a later statement, and writes the stamps itself: a new fault is CLAIMED there (`newly_seen` is
// true for exactly one check), a standing one refreshed, an agreeing one cleared. The lease fails open, so the claim is the
// SQL's: two checks at once tell once.
//
//   - a NEW fault: the treasurers told once (notifyDriftSeen, through notify()), one sweep-log line (`flagged`, the account
//     id, never a figure) and finances:checks_update { accountId };
//   - a CLEARED fault (it agrees again): finances:checks_update { accountId };
//   - a standing fault: nothing (it was told when first seen; the stamps keep its figures for the operator);
//   - a failed page: nothing of it is stamped (the function is one transaction), one `failed` line, and that org stops
//     for tonight; the next org is still checked;
//   - per org, one `told` count line (recipients) and one `told_nobody` line (faults no treasurer could be told of), when
//     any; a notice that failed to send counts the org `failed`; orgs not reached before the deadline, `deferred`.
// Nothing here throws.

import { supabase, broadcastToOrg } from '../common.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
// Direct import, never via the lib/db.js barrel.
import { notifyDriftSeen } from '../financeNotices.js';
import { CRON_JOBS } from '../../cronJobs.js';
import { log as baseLog } from '../../log.js';
import type { SweepLogEntry } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.financeDrift' });

const JOB = 'finance_drift';
/** Accounts per finance_drift_check call (041 clamps to 1-500). */
export const FINANCE_DRIFT_PAGE = 500;
/** Runaway backstop: 2,000 pages of 500 is a million accounts in one org. */
const MAX_PAGES = 2000;
/** The run stops starting work this long before its lease hold runs out. */
const DEADLINE_MARGIN_MS = 30_000;

export interface FinanceDriftResult {
    orgs: number;
    checked: number;
    newFaults: number;
    cleared: number;
    told: number;
    deferred: boolean;
    failed: boolean;
}

interface DriftPage { lastId: number | null; checked: number; faults: Array<{ accountId: number; newlySeen: boolean }>; cleared: number[] }

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** finance_drift_check's answer, or null when it is not the shape 041 returns. */
function readPage(data: unknown): DriftPage | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const d = data as { last_id?: unknown; checked?: unknown; faults?: unknown; cleared?: unknown };
    if (!(d.last_id === null || isId(d.last_id))) return null;
    if (typeof d.checked !== 'number' || !Number.isInteger(d.checked) || d.checked < 0) return null;
    if (!Array.isArray(d.faults) || !Array.isArray(d.cleared)) return null;
    const faults: DriftPage['faults'] = [];
    for (const f of d.faults as Array<{ account_id?: unknown; newly_seen?: unknown }>) {
        if (!f || !isId(f.account_id) || typeof f.newly_seen !== 'boolean') return null;
        faults.push({ accountId: f.account_id, newlySeen: f.newly_seen });
    }
    if (!(d.cleared as unknown[]).every(isId)) return null;
    return { lastId: d.last_id, checked: d.checked, faults, cleared: d.cleared as number[] };
}

const signal = (organizationId: string, accountId: number) => {
    void broadcastToOrg(organizationId, 'finances:checks_update', { accountId })
        .catch((err: unknown) => log.warn('finances:checks_update not sent', { organizationId, err }));
};

/** One org: page through its accounts. Lines are added to `lines`; returns false when a page failed. */
async function checkOrg(organizationId: string, lines: SweepLogEntry[], result: FinanceDriftResult): Promise<boolean> {
    let after: number | null = null;
    let told = 0;
    let toldNobody = 0;
    let ok = true;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) { log.warn('finance drift: the account pages did not end', { organizationId }); ok = false; break; }
        const { data, error }: { data: unknown; error: { code?: string } | null } =
            await supabase.rpc('finance_drift_check', { p_org: organizationId, p_after: after, p_limit: FINANCE_DRIFT_PAGE });
        const read: DriftPage | null = error ? null : readPage(data);
        if (!read) {
            log.warn('finance drift: a page could not be checked', { organizationId, code: error?.code ?? 'shape' });
            ok = false;
            break;
        }
        result.checked += read.checked;
        for (const f of read.faults) {
            if (!f.newlySeen) continue;
            result.newFaults += 1;
            lines.push({ organizationId, job: JOB, subject: 'treasury_account', recordId: String(f.accountId), outcome: 'flagged' });
            signal(organizationId, f.accountId);
            try {
                const n = (await notifyDriftSeen(organizationId, f.accountId)).length;
                if (n > 0) told += n; else toldNobody += 1;
            } catch (e) {
                ok = false;
                log.warn('finance drift: the treasurers could not be told', { organizationId, accountId: f.accountId, kind: e instanceof Error ? e.name : typeof e });
            }
        }
        for (const accountId of read.cleared) {
            result.cleared += 1;
            signal(organizationId, accountId);
        }
        if (read.checked < FINANCE_DRIFT_PAGE || read.lastId === null) break;
        // The keyset must move forward, or the loop would read one page for ever.
        if (after !== null && read.lastId <= after) { log.warn('finance drift: the account pages did not advance', { organizationId }); ok = false; break; }
        after = read.lastId;
    }
    result.told += told;
    if (told > 0) lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'told', count: told });
    if (toldNobody > 0) lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'told_nobody', count: toldNobody });
    if (!ok) lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'failed' });
    return ok;
}

/** The finance_drift cron body (see the file comment). Never throws. */
export async function runFinanceDrift(opts: { nowMs?: number; stopAtMs?: number } = {}): Promise<FinanceDriftResult> {
    const result: FinanceDriftResult = { orgs: 0, checked: 0, newFaults: 0, cleared: 0, told: 0, deferred: false, failed: false };
    const nowMs = opts.nowMs ?? Date.now();
    const stopAtMs = opts.stopAtMs ?? Date.now() + CRON_JOBS.finance_drift.holdSeconds * 1000 - DEADLINE_MARGIN_MS;
    let orgs: string[];
    try {
        orgs = await listModuleOrgs('finances', nowMs);
    } catch (e) {
        log.warn('finance drift: the orgs could not be judged; nothing checked', { kind: e instanceof Error ? e.name : typeof e });
        return { ...result, failed: true };
    }
    result.orgs = orgs.length;
    const lines: SweepLogEntry[] = [];
    for (const organizationId of orgs) {
        if (Date.now() >= stopAtMs) {
            result.deferred = true;
            lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'deferred' });
            continue;
        }
        try {
            if (!(await checkOrg(organizationId, lines, result))) result.failed = true;
        } catch (e) {
            result.failed = true;
            lines.push({ organizationId, job: JOB, subject: null, recordId: null, outcome: 'failed' });
            log.warn('finance drift: an org threw', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        }
    }
    try { await recordSweepActions(lines); } catch { result.failed = true; }
    return result;
}
