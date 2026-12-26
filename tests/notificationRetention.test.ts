import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
// The notifications inbox had no retention (rows accrued forever). A daily cron
// now prunes READ-OR-RESOLVED rows older than 180 days.
//   • never deletes rows newer than the cutoff (fresh notifications survive);
//   • Owed work does not expire because nobody did it; a resolved action and an
//     fyi row are swept like any other.
//   • deletes in <=500-id chunks — postgrest serialises .in() into the request
//     URI, so a whole-batch delete of thousands of ids overflows the gateway
//     (HTTP 414) and silently no-ops (the bug this test guards against);
//   • PostgREST's max-rows trims every page WITHOUT an error.
//   • a page whose delete removes nothing ends the run (it can never spin on the same rows);
//   • never throws and prunes NOTHING on a degenerate `days` (NaN) arg;

import type { FakeDb } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const info = vi.fn();
    const logger: Record<string, unknown> = { debug: vi.fn(), info, warn: vi.fn(), error: vi.fn() };
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, info, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// notifications.ts imports the raw push transport.
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: () => Promise.resolve(), loadRecipientProfiles: async () => new Map() }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import * as notif from '../lib/db/notifications';
import { NOTIFICATION_RETENTION_DAYS } from '../lib/notificationSpine';

const OLD = '2020-01-01T00:00:00.000Z';
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const RETAINABLE = 'kind.eq.fyi,resolved_at.not.is.null';

type SeedOpts = { kind?: 'fyi' | 'action'; resolvedAt?: string | null; org?: string };
const seed = (n: number, createdAt: string, startId = 1, opts: SeedOpts = {}) => {
    const rows = (h.db.tables.notifications ||= []);
    for (let i = 0; i < n; i++) {
        rows.push({
            id: startId + i,
            created_at: createdAt,
            kind: opts.kind ?? 'fyi',
            resolved_at: opts.resolvedAt ?? null,
            organization_id: opts.org ?? 'org-1',
            title: 'A title that must never be logged',
        });
    }
};
const rows = () => h.db.tables.notifications;
const deleteChunks = () => h.db.writes('notifications').filter((c) => c.verb === 'delete').map((c) => (c.preds.find((p) => p.op === 'in')?.val as unknown[]).length);

beforeEach(() => {
    h.db = makeFakeDb({ notifications: [] });
    h.info.mockClear();
});

describe('pruneOldNotifications — retention sweep', () => {
    it('deletes only rows older than the cutoff; fresh rows survive', async () => {
        seed(3, OLD, 1);                              // ancient → prune
        seed(2, new Date().toISOString(), 100);       // fresh → keep
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(3);
        expect(rows().map((r) => r.id).sort((a, b) => Number(a) - Number(b))).toEqual([100, 101]);
    });

    it('chunks the delete at <=500 ids (never a giant .in() URI)', async () => {
        seed(1200, OLD, 1);
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(1200);
        expect(rows().length).toBe(0);
        expect(Math.max(...deleteChunks())).toBeLessThanOrEqual(500);
        expect(deleteChunks()).toEqual([500, 500, 200]);
    });

    it('Clears a backlog far past the 1,000-row server cap in ONE run, ending on an empty page', async () => {
        seed(5001, OLD, 1);
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(5001);
        expect(rows().length).toBe(0);
        const selects = h.db.reads('notifications');
        expect(selects.length).toBe(Math.ceil(5001 / 500) + 1);
        expect(Math.max(...deleteChunks())).toBeLessThanOrEqual(500);
    });

    it('A server cap BELOW the page size shortens every page — a short page is still not the end', async () => {
        h.db.maxRows = 200;
        seed(1234, OLD, 1);
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(1234);
        expect(rows().length).toBe(0);
    });

    it('a delete that removes nothing ends the run — it never spins on the same page', async () => {
        seed(10, OLD, 1);
        // Every delete "succeeds" and matches nothing (a no-op the loop must notice).
        h.db.beforeWrite = (c) => { if (c.verb === 'delete') c.preds.push({ op: 'eq', col: 'id', val: -1 }); };
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(0);
        expect(rows().length).toBe(10);
        expect(h.db.reads('notifications')).toHaveLength(1);
    });

    it('a failed delete ends the run and counts only what went', async () => {
        seed(1200, OLD, 1);
        let deletes = 0;
        h.db.fail = (c) => (c.verb === 'delete' && ++deletes === 2 ? { code: '57014', message: 'timeout' } : null);
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(500);
        expect(rows().length).toBe(700);
    });

    it('never throws and prunes nothing on a NaN days arg', async () => {
        seed(3, OLD, 1);
        const deleted = await notif.pruneOldNotifications(NaN as unknown as number);
        expect(deleted).toBe(0);
        expect(rows().length).toBe(3);          // untouched
        expect(deleteChunks()).toEqual([]);
    });

    it('no-ops cleanly on an empty table', async () => {
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(0);
        expect(deleteChunks()).toEqual([]);
    });
});

describe('pruneOldNotifications — the spine (29g)', () => {
    it('An OPEN action older than the cutoff SURVIVES the sweep', async () => {
        seed(3, OLD, 1, { kind: 'action', resolvedAt: null });   // owed work, six years old
        seed(2, OLD, 10, { kind: 'fyi' });                         // swept
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(2);
        expect(rows().map((r) => r.id).sort((a, b) => Number(a) - Number(b))).toEqual([1, 2, 3]);
        expect(rows().every((r) => r.kind === 'action' && r.resolved_at === null)).toBe(true);
        // The exclusion is in the QUERY — the select AND the delete send exactly this.
        const ors = h.db.calls.filter((c) => c.table === 'notifications').map((c) => c.preds.filter((p) => p.op === 'or').map((p) => p.val));
        expect(ors.length).toBeGreaterThan(1);
        for (const o of ors) expect(o).toEqual([RETAINABLE]);
    });

    it('the delete repeats the predicate: an id it was handed that no longer qualifies is kept', async () => {
        seed(2, OLD, 1, { kind: 'action', resolvedAt: '2020-02-01T00:00:00.000Z' });
        // Between the page and the delete, one row stops qualifying (reopened owed work).
        h.db.beforeWrite = (c) => { if (c.verb === 'delete') (rows().find((r) => r.id === 1) as Record<string, unknown>).resolved_at = null; };
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(1);
        expect(rows().map((r) => r.id)).toEqual([1]);
    });

    it('a RESOLVED action older than the cutoff is deleted like any read row', async () => {
        seed(2, OLD, 1, { kind: 'action', resolvedAt: '2020-02-01T00:00:00.000Z' });
        seed(1, OLD, 5, { kind: 'action', resolvedAt: null });
        const deleted = await notif.pruneOldNotifications(90);
        expect(deleted).toBe(2);
        expect(rows().map((r) => r.id)).toEqual([5]);
    });

    it('the default window is 180 days (NOTIFICATION_RETENTION_DAYS): 179-day-old rows stay, 181-day-old rows go', async () => {
        expect(NOTIFICATION_RETENTION_DAYS).toBe(180);
        seed(1, daysAgo(179), 1);
        seed(1, daysAgo(181), 2);
        seed(1, daysAgo(181), 3, { kind: 'action', resolvedAt: null });
        const deleted = await notif.pruneOldNotifications();
        expect(deleted).toBe(1);
        expect(rows().map((r) => r.id).sort((a, b) => Number(a) - Number(b))).toEqual([1, 3]);
    });

    it('Logs a count per org — ids only, never contents — and returns the same counts', async () => {
        seed(3, OLD, 1, { org: 'org-a' });
        seed(2, OLD, 10, { org: 'org-b' });
        seed(1, OLD, 20, { org: 'org-b', kind: 'action', resolvedAt: null });   // survives, not counted
        const result = await notif.pruneOldNotificationsByOrg(90);
        expect(result).toEqual({ total: 5, byOrg: { 'org-a': 3, 'org-b': 2 } });
        expect(h.info).toHaveBeenCalledWith('pruneOldNotifications swept', { total: 5, byOrg: { 'org-a': 3, 'org-b': 2 } });
        const logged = JSON.stringify(h.info.mock.calls);
        expect(logged).not.toMatch(/title|body|created_at/);
    });
});
