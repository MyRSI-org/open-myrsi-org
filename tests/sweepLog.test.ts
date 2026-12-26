// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The table has no free-text column and CHECKs every field; the writer refuses what a CHECK would
// refuse BEFORE the insert, because one bad line would fail the whole 500-line batch it rides in.
// Refusals name the FIELD, never the value (the value could be the very content the log must never
// hold).
// =============================================================================

import type { FakeDb } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { recordSweepActions, sweepActionRow, SweepLog, SWEEP_LOG_INSERT_CHUNK } from '../lib/db/sweeps/log';
import type { SweepLogEntry } from '../lib/sweeps';

const ORG = '00000000-0000-4000-8000-000000000001';
const ok: SweepLogEntry = { organizationId: ORG, job: 'government_windows', subject: 'government_election', recordId: 'election:12', outcome: 'flagged' };

beforeEach(() => {
    h.db = makeFakeDb({ sweep_actions: [] });
    (h.logger.warn as ReturnType<typeof vi.fn>).mockClear();
});

describe('sweepActionRow — the 009 CHECKs, before the insert', () => {
    it('builds the row for a good line (count defaults to 1)', () => {
        expect(sweepActionRow(ok)).toEqual({ row: { organization_id: ORG, job: 'government_windows', subject: 'government_election', record_id: 'election:12', outcome: 'flagged', count: 1 } });
        expect(sweepActionRow({ ...ok, subject: null, recordId: null, outcome: 'deferred' })).toMatchObject({ row: { subject: null, record_id: null } });
    });

    it.each([
        ['a job that is not a word', { job: 'Government Windows' }, ['job']],
        ['a subject that is not a word', { subject: 'an election called Spring' }, ['subject']],
        ['a record id with words in it', { recordId: 'Spring election' }, ['recordId']],
        ['a record id past 128 characters', { recordId: 'x'.repeat(129) }, ['recordId']],
        ['an outcome the table does not know', { outcome: 'seated' as SweepLogEntry['outcome'] }, ['outcome']],
        ['a zero count', { count: 0 }, ['count']],
        ['a fractional count', { count: 1.5 }, ['count']],
        ['an org id that is not a uuid', { organizationId: 'org-1' }, ['organizationId']],
        ['a shift id on a duty job (D-56)', { job: 'duty_cleanup', subject: 'duty_shifts', recordId: '10000000-0000-4000-8000-000000000001', outcome: 'expired' as const }, ['recordId']],
        ['a shift id under a duty subject on another job', { job: 'platform_daily', subject: 'duty_shifts', recordId: 'abc' }, ['recordId']],
    ])('refuses %s — naming the field, not the value', (_label, over, fields) => {
        const out = sweepActionRow({ ...ok, ...(over as Partial<SweepLogEntry>) });
        expect(out).toEqual({ problems: fields });
    });

    it('a duty COUNT line is fine', () => {
        expect(sweepActionRow({ organizationId: ORG, job: 'duty_cleanup', subject: 'duty_shifts', recordId: null, outcome: 'expired', count: 4 })).toHaveProperty('row');
    });
});

describe('recordSweepActions — best-effort, batched', () => {
    it('drops a malformed line, writes the rest, and logs only field names', async () => {
        const out = await recordSweepActions([ok, { ...ok, recordId: 'Colonel Smith' }]);
        expect(out).toEqual({ written: 1, dropped: 1, lost: 0 });
        expect(h.db.tables.sweep_actions).toHaveLength(1);
        expect(JSON.stringify((h.logger.warn as ReturnType<typeof vi.fn>).mock.calls)).not.toContain('Colonel Smith');
    });

    it('inserts in chunks of 500', async () => {
        const lines = Array.from({ length: 1201 }, (_, i) => ({ ...ok, recordId: `election:${i}` }));
        await expect(recordSweepActions(lines)).resolves.toEqual({ written: 1201, dropped: 0, lost: 0 });
        expect(h.db.writes('sweep_actions').map((c) => c.rows?.length)).toEqual([SWEEP_LOG_INSERT_CHUNK, SWEEP_LOG_INSERT_CHUNK, 201]);
    });

    it('never throws: a failed insert is counted lost', async () => {
        h.db.fail = () => ({ code: '42P01', message: 'relation does not exist' });
        await expect(recordSweepActions([ok])).resolves.toEqual({ written: 0, dropped: 0, lost: 1 });
    });

    it('SweepLog flushes when full and totals every flush', async () => {
        const log = new SweepLog(2);
        log.add(ok);
        await log.flushIfFull();
        expect(h.db.tables.sweep_actions).toHaveLength(0);
        log.add(ok);
        await log.flushIfFull();
        expect(h.db.tables.sweep_actions).toHaveLength(2);
        log.add({ ...ok, outcome: 'nonsense' as SweepLogEntry['outcome'] });
        await expect(log.flush()).resolves.toEqual({ written: 2, dropped: 1, lost: 0 });
    });
});
