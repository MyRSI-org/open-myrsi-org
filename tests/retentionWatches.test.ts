// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
//   - a slot that ended more than 90 days ago goes; one inside the 90 days, one running and one ahead stay (whenever it
//     started);
//   - a backlog past the server row cap clears in one run; a page that deletes nothing stops the run;
//   - what went is ONE count line per org (`duty_watches`, `pruned`), never a slot id or a holder;
//   - never throws: a failed read deletes nothing.
// =============================================================================

import type { FakeDb, Row } from './fixtures/sweepFakeDb';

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
vi.mock('../lib/db/duty.js', () => ({ expireShifts: vi.fn() }));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { pruneEndedWatches, runDailyRetention } from '../lib/db/sweeps/retention';
import { WATCH_RETENTION_DAYS } from '../lib/dutyWatch';

const NOW = Date.parse('2026-10-19T03:10:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const slotId = (n: number) => `e2e2e2e2-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** A slot ending at `endsMs`, two hours long, held by member n. */
const slot = (n: number, org: string, endsMs: number): Row => ({
    id: slotId(n), organization_id: org, starts_at: iso(endsMs - 2 * HOUR), ends_at: iso(endsMs), holder_id: n, capability: null,
});
const slots = () => (h.db.tables.duty_watches ?? []).map((r) => r.id);
const lines = () => (h.db.tables.sweep_actions ?? []) as Array<Record<string, unknown>>;

beforeEach(() => {
    h.db = makeFakeDb({ duty_watches: [], duty_shifts: [], sweep_actions: [], notifications: [] }, { defaults: { sweep_actions: () => ({ created_at: new Date().toISOString() }) } });
});

describe('pruneEndedWatches — 90 days after the end', () => {
    it('an ended slot past 90 days goes; inside 90 days, running and ahead stay', async () => {
        expect(WATCH_RETENTION_DAYS).toBe(90);
        h.db.tables.duty_watches.push(
            slot(1, ORG_A, NOW - 91 * DAY),            // goes
            slot(2, ORG_A, NOW - 90 * DAY - MIN),      // just past → goes
            slot(3, ORG_A, NOW - 90 * DAY + MIN),      // just inside → stays
            slot(4, ORG_B, NOW + HOUR),                // running → stays
            slot(5, ORG_B, NOW + 10 * DAY),            // ahead → stays
            slot(6, ORG_B, NOW - 200 * DAY),           // another org → goes
        );
        const out = await pruneEndedWatches(90, NOW);
        expect(out).toEqual({ total: 3, byOrg: { [ORG_A]: 2, [ORG_B]: 1 } });
        expect(slots().sort()).toEqual([slotId(3), slotId(4), slotId(5)]);
        // Every delete names the age itself: it can only remove what the page picked.
        for (const d of h.db.writes('duty_watches')) {
            expect(d.verb).toBe('delete');
            expect(d.preds).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'lt', col: 'ends_at' })]));
        }
    });

    it('clears a backlog past the server row cap in one run, ending on an empty page', async () => {
        h.db.maxRows = 200;
        for (let n = 1; n <= 700; n++) h.db.tables.duty_watches.push(slot(n, n % 2 ? ORG_A : ORG_B, NOW - 100 * DAY));
        h.db.tables.duty_watches.push(slot(5000, ORG_A, NOW + HOUR));
        const out = await pruneEndedWatches(90, NOW);
        expect(out.total).toBe(700);
        expect(slots()).toEqual([slotId(5000)]);
    });

    it('a page that deletes nothing ends the run instead of spinning', async () => {
        for (let n = 1; n <= 5; n++) h.db.tables.duty_watches.push(slot(n, ORG_A, NOW - 100 * DAY));
        h.db.beforeWrite = (c) => { if (c.verb === 'delete') c.preds.push({ op: 'eq', col: 'id', val: 'nothing' }); };
        await expect(pruneEndedWatches(90, NOW)).resolves.toEqual({ total: 0, byOrg: {} });
        expect(h.db.reads('duty_watches')).toHaveLength(1);
    });

    it('never throws: a failed read deletes nothing', async () => {
        h.db.tables.duty_watches.push(slot(1, ORG_A, NOW - 100 * DAY));
        h.db.fail = (c) => (c.table === 'duty_watches' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(pruneEndedWatches(90, NOW)).resolves.toEqual({ total: 0, byOrg: {} });
        expect(slots()).toEqual([slotId(1)]);
    });
});

describe('runDailyRetention — the watch pass and its count line', () => {
    it('one count line per org, never a slot id or a holder', async () => {
        h.db.tables.duty_watches.push(slot(1, ORG_A, NOW - 100 * DAY), slot(2, ORG_A, NOW - 95 * DAY), slot(3, ORG_B, NOW - 120 * DAY), slot(4, ORG_B, NOW - DAY));
        const out = await runDailyRetention(NOW);
        expect(out.watches).toBe(3);
        const written = lines().filter((l) => l.subject === 'duty_watches')
            .map((l) => ({ org: l.organization_id, job: l.job, record: l.record_id, outcome: l.outcome, count: l.count }));
        expect(written).toEqual(expect.arrayContaining([
            { org: ORG_A, job: 'platform_daily', record: null, outcome: 'pruned', count: 2 },
            { org: ORG_B, job: 'platform_daily', record: null, outcome: 'pruned', count: 1 },
        ]));
        expect(written).toHaveLength(2);
        expect(JSON.stringify(lines())).not.toMatch(/e2e2e2e2-0000/);
        expect(slots()).toEqual([slotId(4)]);
    });
});
