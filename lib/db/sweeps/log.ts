// The job, the org, the kind of record, the record's id as text (or nothing, on a count line), an
// outcome word and a count. It has no free-text column, so "never contents" is structural — and this
// writer refuses a line the table's CHECKs would refuse, before it is sent, so one bad line never
// fails the batch it rides in. Duty lines never carry a shift id (duty is never logged as activity);
// the retention and duty writers pass `recordId: null` and a per-org count.
//
// A failed insert is a structured-log warning, never a throw.
//
// Read by exactly one place — the operator's health strip (lib/db/platform.ts
// readSystemHealthFacts: two 24-hour head counts and the last write time). No tenant read path
// exists; tests/sweepActionsInventory.test.ts keeps it that way.

import { supabase } from '../common.js';
import { log as baseLog } from '../../log.js';
import { SWEEP_OUTCOMES, type SweepLogEntry, type SweepOutcome } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.log' });

/**
 * The 009 CHECKs, mirrored exactly (a line the table would refuse would fail the whole batch it
 * rides in): a word for the job and the subject, an id-shaped record id, a known outcome, a count
 * of at least one, and never a record id on a duty line.
 */
const WORD_RE = /^[a-z][a-z0-9_]{0,39}$/;
const RECORD_ID_RE = /^[A-Za-z0-9:_.-]{1,128}$/;
const ORG_ID_RE = /^[0-9a-fA-F-]{36}$/;
const DUTY_RE = /^duty/;
const OUTCOMES: ReadonlySet<string> = new Set(SWEEP_OUTCOMES);

/** Rows per insert. One statement, well under any request-size limit (every value is short). */
export const SWEEP_LOG_INSERT_CHUNK = 500;

interface SweepActionRow {
    organization_id: string;
    job: string;
    subject: string | null;
    record_id: string | null;
    outcome: SweepOutcome;
    count: number;
}

/**
 * The row for a log line, or the names of the fields that would break a CHECK. Only field NAMES
 * are ever reported — a malformed value could be the very content the log must never hold.
 */
export function sweepActionRow(entry: SweepLogEntry): { row: SweepActionRow } | { problems: string[] } {
    const problems: string[] = [];
    const count = entry.count ?? 1;
    if (typeof entry.organizationId !== 'string' || !ORG_ID_RE.test(entry.organizationId)) problems.push('organizationId');
    if (typeof entry.job !== 'string' || !WORD_RE.test(entry.job)) problems.push('job');
    if (entry.subject !== null && (typeof entry.subject !== 'string' || !WORD_RE.test(entry.subject))) problems.push('subject');
    if (entry.recordId !== null && (typeof entry.recordId !== 'string' || !RECORD_ID_RE.test(entry.recordId))) problems.push('recordId');
    // 009 sweep_actions_duty_counts_only: a duty line is a count, never a shift's id.
    if (entry.recordId !== null && (DUTY_RE.test(String(entry.job)) || (typeof entry.subject === 'string' && DUTY_RE.test(entry.subject)))) problems.push('recordId');
    if (!OUTCOMES.has(entry.outcome)) problems.push('outcome');
    if (!Number.isInteger(count) || count < 1) problems.push('count');
    if (problems.length > 0) return { problems };
    return {
        row: {
            organization_id: entry.organizationId,
            job: entry.job,
            subject: entry.subject,
            record_id: entry.recordId,
            outcome: entry.outcome,
            count,
        },
    };
}

/**
 * Write log lines. Malformed lines are dropped (named, never shown); the rest go in chunks. Never
 * throws. Returns what was written and what was dropped or lost.
 */
export async function recordSweepActions(entries: readonly SweepLogEntry[]): Promise<{ written: number; dropped: number; lost: number }> {
    const rows: SweepActionRow[] = [];
    let dropped = 0;
    for (const entry of entries) {
        const built = sweepActionRow(entry);
        if ('row' in built) rows.push(built.row);
        else {
            dropped += 1;
            log.warn('sweep log: dropped a malformed line', { job: typeof entry.job === 'string' && WORD_RE.test(entry.job) ? entry.job : null, fields: built.problems });
        }
    }
    let written = 0;
    let lost = 0;
    for (let i = 0; i < rows.length; i += SWEEP_LOG_INSERT_CHUNK) {
        const chunk = rows.slice(i, i + SWEEP_LOG_INSERT_CHUNK);
        try {
            const { error } = await supabase.from('sweep_actions').insert(chunk);
            if (error) {
                lost += chunk.length;
                log.warn('sweep log: write failed', { code: error.code, lines: chunk.length });
            } else {
                written += chunk.length;
            }
        } catch (err) {
            lost += chunk.length;
            log.warn('sweep log: write threw', { err, lines: chunk.length });
        }
    }
    return { written, dropped, lost };
}

/**
 * A job's log for one run: lines are added as the work happens and written in batches. `add` is
 * synchronous (a tick function's `t.log` returns nothing); the runner awaits `flushIfFull` between
 * orgs and `flush` at the end.
 */
export class SweepLog {
    private pending: SweepLogEntry[] = [];
    private totals = { written: 0, dropped: 0, lost: 0 };

    constructor(private readonly batch: number = SWEEP_LOG_INSERT_CHUNK) {}

    add(entry: SweepLogEntry): void {
        this.pending.push(entry);
    }

    get size(): number {
        return this.pending.length;
    }

    async flushIfFull(): Promise<void> {
        if (this.pending.length >= this.batch) await this.flush();
    }

    async flush(): Promise<{ written: number; dropped: number; lost: number }> {
        const lines = this.pending;
        this.pending = [];
        if (lines.length > 0) {
            const r = await recordSweepActions(lines);
            this.totals.written += r.written;
            this.totals.dropped += r.dropped;
            this.totals.lost += r.lost;
        }
        return { ...this.totals };
    }
}
