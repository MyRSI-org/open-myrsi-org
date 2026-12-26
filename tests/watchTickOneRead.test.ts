// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// 16.0.6 perf: the watch tick reads its three passes' candidates in ONE keyset read
// (lib/db/sweeps/dutyWatches.ts readAllCandidates)
// =============================================================================
// The OR of the three rules (passRule, one definition each), selecting DUE_COLS and never a claim column, split in code by the
// slot's times (passOfSlot). Proved against the duty fake: the split equals each pass's own read, slot for slot, over every
// combination the rules turn on, boundaries included; an idle minute costs two reads, not four; past its page limit each pass
// reads its own as before.

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, spine: null as unknown as ReturnType<typeof spineModel> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb, spineModel: model } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    h.spine = model(() => h.db);
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Parameters<ReturnType<typeof spineModel>['resolveNotifications']>[0]) => h.spine.resolveNotifications(i),
    createNotification: async () => null,
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M } = W;
const MIN = 60_000;
const HOUR = 60 * MIN;
const { cache } = await import('../lib/cache');
const sweep = await import('../lib/db/sweeps/dutyWatches');
const { runWatchTick, readAllCandidates, readPassCandidates, passOfSlot, passTree, laterThan, PASSES } = sweep;

const NOW = Date.parse('2026-11-20T12:05:00.000Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const slotReads = () => h.db.calls.filter((c) => c.table === 'duty_watches' && c.verb === 'select');
const tickReads = () => h.db.calls.filter((c) => c.verb === 'select' && (c.table === 'duty_watches' || c.table === 'notifications'));

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.db.tables.pricing_tiers = [{ tier_name: 'free', max_members: null, is_active: true }];
    h.db.tables.sweep_actions = [];
    h.spine.reset();
    cache.clear();
});

/**
 * Every combination the three rules turn on: holder or none; each claim column set or not; claimed long ago or just now; and
 * starts and ends across every boundary (now, 15 minutes either side, a slot of 30 minutes to 12 hours, 031's window).
 */
function seedMatrix(): void {
    const starts = [-13 * HOUR, -2 * HOUR, -45 * MIN, -15 * MIN - 1, -15 * MIN, -15 * MIN + 1, -MIN, 0, 1, 10 * MIN, 15 * MIN, 15 * MIN + 1, 2 * HOUR];
    const lengths = [30 * MIN, 45 * MIN, 2 * HOUR, 12 * HOUR];
    for (const s of starts) for (const len of lengths) for (const holder of [null, M.mate]) {
        for (const reminded of [null, at(-HOUR)]) for (const gap of [null, at(-HOUR)]) for (const claimed of [-HOUR, -15 * MIN, -MIN]) {
            if (holder === null && claimed !== -HOUR) continue;
            h.db.addWatch({
                starts_at: at(s), ends_at: at(s + len), holder_id: holder, claimed_at: holder === null ? null : at(claimed),
                reminded_at: reminded, gap_told_at: gap,
            });
        }
    }
}

describe('one read, split in code', () => {
    it('slot for slot, each pass\'s share of the one read is its own read, over every combination and boundary', async () => {
        seedMatrix();
        const one = (await readAllCandidates(NOW))!;
        expect(one).not.toBeNull();
        for (const pass of PASSES) {
            const own = (await readPassCandidates(pass, NOW)).map((r) => r.id);
            expect(one[pass].map((r) => r.id)).toEqual(own);
            // Not vacuous: each pass has slots, and the matrix holds slots no pass takes.
            expect(own.length).toBeGreaterThan(0);
        }
        const taken = PASSES.reduce((n, p) => n + one[p].length, 0);
        expect(taken).toBeLessThan(h.db.tables.duty_watches.length);
    });

    it('the one read selects the due columns, never a claim column, and its tree is the three rules\' trees joined', async () => {
        await readAllCandidates(NOW);
        const [call] = slotReads();
        expect(call.columns).toBe('id, organization_id, starts_at, ends_at, holder_id');
        expect(call.columns).not.toMatch(/reminded_at|gap_told_at|claimed_at/);
        expect(passTree(PASSES, NOW)).toBe(PASSES.map((p) => passTree([p], NOW)).join(','));
    });

    it('the split is exact to the microsecond the database keeps', () => {
        const t = '2026-11-20T12:05:00';
        expect(laterThan(`${t}.000500+00:00`, NOW)).toBe(true);
        expect(laterThan(`${t}.000000+00:00`, NOW)).toBe(false);
        expect(laterThan(`${t}+00:00`, NOW)).toBe(false);
        expect(laterThan(`${t}.001+00:00`, NOW)).toBe(true);
        expect(laterThan('2026-11-20T12:04:59.999999+00:00', NOW)).toBe(false);
        // A slot ending half a millisecond after now has not ended: it is a no-show's, never the end's.
        expect(passOfSlot({ starts_at: '2026-11-20T11:00:00+00:00', ends_at: `${t}.000500+00:00` }, NOW)).toBe('noShow');
        expect(passOfSlot({ starts_at: '2026-11-20T11:00:00+00:00', ends_at: `${t}+00:00` }, NOW)).toBe('ended');
        expect(passOfSlot({ starts_at: `${t}.000001+00:00`, ends_at: '2026-11-20T13:00:00+00:00' }, NOW)).toBe('reminder');
    });
});

describe('an idle minute', () => {
    it('costs two reads, not four (one slot read and the stale gaps read)', async () => {
        // A slot nobody holds, well ahead: no pass takes it.
        h.db.addWatch({ starts_at: at(3 * HOUR), ends_at: at(5 * HOUR) });
        h.db.calls = [];
        for (const pass of PASSES) await readPassCandidates(pass, NOW);
        const before = slotReads().length + 1; // the three passes' own reads, then the stale gaps read
        h.db.calls = [];
        const r = await runWatchTick(new Date(NOW));
        expect(r).toEqual({ orgs: 0, reminded: 0, gaps: 0, settled: 0 });
        const after = tickReads().length;
        expect(h.db.calls.filter((c) => c.verb !== 'select')).toEqual([]);
        expect([before, after]).toEqual([4, 2]);
    });
});

describe('the tick on the one read', () => {
    it('reminds, owes the no-show and settles the end as it did', async () => {
        const now = Date.now();
        const soon = h.db.addWatch({ holder_id: M.mate, starts_at: new Date(now + 10 * MIN).toISOString(), ends_at: new Date(now + 2 * HOUR).toISOString() });
        const late = h.db.addWatch({ holder_id: M.third, starts_at: new Date(now - 20 * MIN).toISOString(), ends_at: new Date(now + 2 * HOUR).toISOString() });
        const ended = h.db.addWatch({ holder_id: M.lead, starts_at: new Date(now - 3 * HOUR).toISOString(), ends_at: new Date(now - HOUR).toISOString(), reminded_at: new Date(now - 4 * HOUR).toISOString() });
        h.db.calls = [];
        const r = await runWatchTick(new Date(now));
        expect(r).toMatchObject({ orgs: 1, reminded: 1, gaps: 1 });
        const candidateReads = h.db.calls.filter((c) => c.table === 'duty_watches' && c.verb === 'select' && c.columns === 'id, organization_id, starts_at, ends_at, holder_id');
        expect(candidateReads).toHaveLength(2);
        const row = (w: { id?: unknown }) => h.db.tables.duty_watches.find((x) => x.id === w.id)!;
        expect(row(soon).reminded_at).not.toBeNull();
        expect(row(late).gap_told_at).not.toBeNull();
        expect(row(ended).reminded_at).toBeNull();
        // The slots came from the one read alone (its page and the empty one): no pass read its own.
        const own = slotReads().filter((c) => c.columns === 'id, organization_id');
        expect(own).toEqual([]);
    });
});

describe('a failed one read', () => {
    it('skips the reminder and the no-show for the minute, and the end still reads its own and settles, as before', async () => {
        const now = Date.now();
        const soon = h.db.addWatch({ holder_id: M.mate, starts_at: new Date(now + 10 * MIN).toISOString(), ends_at: new Date(now + 2 * HOUR).toISOString() });
        const ended = h.db.addWatch({ holder_id: M.lead, starts_at: new Date(now - 3 * HOUR).toISOString(), ends_at: new Date(now - HOUR).toISOString(), reminded_at: new Date(now - 4 * HOUR).toISOString() });
        h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
        h.db.calls = [];
        const r = await runWatchTick(new Date(now));
        expect(r).toMatchObject({ reminded: 0, gaps: 0 });
        const row = (w: { id?: unknown }) => h.db.tables.duty_watches.find((x) => x.id === w.id)!;
        expect(row(soon).reminded_at).toBeNull();
        // The end's own read (the old per-pass read), not held by the failed one: the ended slot is cleared this minute.
        expect(slotReads().filter((c) => c.columns === 'id, organization_id').length).toBeGreaterThan(0);
        expect(row(ended).reminded_at).toBeNull();
        // The next minute reminds.
        await runWatchTick(new Date(now));
        expect(row(soon).reminded_at).not.toBeNull();
    });
});

describe('past its page limit, each pass reads its own (no pass cut shorter than its own read cuts it)', () => {
    it('the one read past its limit gives way, and each pass reads its own, the due reminder beside them included', async () => {
        const now = Date.now();
        // 501 ended slots: past one page of the one read (its limit shrunk to one page here; MAX_PAGES in the cron).
        for (let i = 0; i < 501; i++) {
            h.db.addWatch({ organization_id: W.OTHER, starts_at: new Date(now - 3 * HOUR).toISOString(), ends_at: new Date(now - HOUR).toISOString(), reminded_at: new Date(now - 4 * HOUR).toISOString() });
        }
        const soon = h.db.addWatch({ holder_id: M.mate, starts_at: new Date(now + 10 * MIN).toISOString(), ends_at: new Date(now + 2 * HOUR).toISOString() });
        expect(await readAllCandidates(now, 1)).toBeNull();
        expect((await readAllCandidates(now))!.ended).toHaveLength(501);
        h.db.calls = [];
        const r = await runWatchTick(new Date(now), 1);
        expect(r.reminded).toBe(1);
        expect(h.db.tables.duty_watches.find((x) => x.id === soon.id)!.reminded_at).not.toBeNull();
        // The one read's page, then the passes' own reads: the reminder's (its page and the empty one), the no-show's (the
        // empty one) and the end's (two pages and the empty one).
        expect(slotReads().filter((c) => c.columns === 'id, organization_id, starts_at, ends_at, holder_id')).toHaveLength(4);
        expect(slotReads().filter((c) => c.columns === 'id, organization_id')).toHaveLength(3);
        expect(h.db.tables.duty_watches.filter((x) => x.organization_id === W.OTHER && x.reminded_at !== null)).toEqual([]);
    });
});

describe('orgs: the split matches slots back to their own org', () => {
    it('a due slot in each of two orgs lands under its own org in its own pass', async () => {
        h.db.addWatch({ organization_id: ORG, holder_id: M.mate, starts_at: at(10 * MIN), ends_at: at(2 * HOUR) });
        h.db.addWatch({ organization_id: W.OTHER, holder_id: M.outsider, starts_at: at(-20 * MIN), ends_at: at(2 * HOUR), claimed_at: at(-HOUR) });
        const one = (await readAllCandidates(NOW))!;
        expect(one.reminder.map((r) => r.organization_id)).toEqual([ORG]);
        expect(one.noShow.map((r) => r.organization_id)).toEqual([W.OTHER]);
        expect(one.ended).toEqual([]);
    });
});
