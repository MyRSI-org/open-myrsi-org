// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// A picture's 90 days (lib/db/sweeps/supportFrames.ts)
// =============================================================================
// Younger, open or reopened reports keep theirs. Claim-first: a second run, or a racing one, deletes nothing again. An event
// that fails puts the path back and keeps the object. Only an object in the report's own org prefix is ever removed.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
const gate = vi.hoisted(() => ({ lines: [] as unknown[] }));
vi.mock('../lib/db/sweeps/log', () => ({
    recordSweepActions: async (lines: unknown[]) => { gate.lines.push(...lines); return { written: lines.length }; },
}));

const { resetSupportWorld, seedUser, seedObject, world, reports, events, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const { runSupportFrames, SUPPORT_FRAMES_MS } = await import('../lib/db/sweeps/supportFrames');
const { readSupportReport } = await import('../lib/db/support/detail');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { FRAME_WORDS } = await import('../lib/support/frames');

const T0 = Date.parse('2026-11-14T12:00:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;

function closedWithFrame(closedAgoMs: number | null, over: Record<string, unknown> = {}): { id: string; key: string } {
    n += 1;
    const org = (over.organization_id as string | undefined) ?? ORG;
    const key = seedObject(`org/${org}/support/11-${String(n).padStart(8, '0')}-0000-4000-8000-000000000000.webp`, 50_000, iso(T0 - 200 * DAY));
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    world.tables.support_reports.push({
        id, organization_id: ORG, kind: 'bug', reporter_id: 11, portal_user_id: null, screen: 'dispatch', words: 'The words stay',
        what_instead: null, blocking: false, envelope: null, frame_path: key, frame_bytes: 50_000, frame_sent: false, frame_deleted_at: null,
        lane: 'app', state: closedAgoMs === null ? 'with_org' : 'answered', state_words: closedAgoMs === null ? null : 'Fixed by a refresh',
        credit_ok: false, fingerprint: 'bug:0000000000000001', witness_count: 1, merged_into: null, thread_id: null, origin: 'org',
        escalated_at: null, escalated_by: null, question: null, answer: null, answered_at: null, valve_offered_at: null, billing_kind: null,
        billing_invoices: [], checklist: null, last_moved_at: iso(T0 - 200 * DAY), closed_at: closedAgoMs === null ? null : iso(T0 - closedAgoMs),
        created_at: iso(T0 - 200 * DAY), ...over,
    });
    return { id, key };
}
const row = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;
const deletedEvents = () => events().filter((e) => e.act === 'frame_deleted');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    resetSupportWorld();
    gate.lines = [];
    n = 0;
    seedUser({ id: 11 });
    seedUser({ id: 11, org: OTHER_ORG });
});
afterEach(() => { vi.useRealTimers(); });

describe('the job', () => {
    it('is daily, held under its interval, outside the 02:00 to 05:00 window', () => {
        expect(CRON_JOBS.support_frames).toMatchObject({ schedule: '20 5 * * *', intervalSeconds: 86_400 });
        expect(CRON_JOBS.support_frames.holdSeconds).toBeLessThan(86_400);
        expect(SUPPORT_FRAMES_MS).toBe(90 * DAY);
    });
});

describe('90 days after close', () => {
    it('the object is gone, the path nulled, frame_deleted_at stamped, one event written; the words stay', async () => {
        const { id, key } = closedWithFrame(91 * DAY);
        const r = await runSupportFrames(T0);
        expect(r).toMatchObject({ deleted: 1, removed: 1, failed: false });
        expect(world.objects.has(key)).toBe(false);
        expect(row(id)).toMatchObject({ frame_path: null, frame_deleted_at: iso(T0), words: 'The words stay', state_words: 'Fixed by a refresh', frame_bytes: 50_000 });
        expect(deletedEvents()).toEqual([expect.objectContaining({ organization_id: ORG, report_id: id, actor: 'system', actor_user_id: null, words: null })]);
        expect(gate.lines).toEqual([{ organizationId: ORG, job: 'support_frames', subject: 'support_reports', recordId: null, outcome: 'pruned', count: 1 }]);
        // The reporter reads the words for it, never a URL.
        expect((await readSupportReport(ORG, { id: 11, roleId: 2, permissions: [] }, id))?.frame).toEqual({ state: 'gone', words: FRAME_WORDS.gone });
    });

    it('a report closed 89 days ago, one still open and one reopened keep their pictures', async () => {
        const young = closedWithFrame(89 * DAY);
        const open = closedWithFrame(null);
        const reopened = closedWithFrame(null, { state: 'with_org', state_words: null });
        await runSupportFrames(T0);
        for (const k of [young, open, reopened]) {
            expect(world.objects.has(k.key)).toBe(true);
            expect(row(k.id).frame_path).toBe(k.key);
        }
        expect(deletedEvents()).toEqual([]);
        expect(gate.lines).toEqual([]);
    });

    it('claim-first: a second run deletes nothing again and writes no second event', async () => {
        closedWithFrame(120 * DAY);
        await runSupportFrames(T0);
        const again = await runSupportFrames(T0 + 1000);
        expect(again).toMatchObject({ deleted: 0, removed: 0 });
        expect(deletedEvents()).toHaveLength(1);
    });

    it('a run that loses the claim to a racing run deletes nothing', async () => {
        const { id, key } = closedWithFrame(120 * DAY);
        world.beforeRun = (call) => {
            if (call.table === 'support_reports' && call.verb === 'update' && call.patch?.frame_path === null) {
                world.beforeRun = null;
                Object.assign(row(id), { frame_path: null, frame_deleted_at: iso(T0 - 1) });
            }
        };
        const r = await runSupportFrames(T0);
        expect(r.deleted).toBe(0);
        expect(world.objects.has(key)).toBe(true);
        expect(deletedEvents()).toEqual([]);
    });

    it('an event that fails puts the path back and keeps the object, for the next run', async () => {
        const { id, key } = closedWithFrame(120 * DAY);
        world.faults['support_report_events:insert'] = { code: '23514', message: 'no' };
        const r = await runSupportFrames(T0);
        expect(r).toMatchObject({ deleted: 0, failed: true });
        expect(row(id)).toMatchObject({ frame_path: key, frame_deleted_at: null });
        expect(world.objects.has(key)).toBe(true);
        await runSupportFrames(T0 + 1000);
        expect(world.objects.has(key)).toBe(false);
    });

    it('a stored path outside the report\'s own org prefix is never removed from storage', async () => {
        const foreign = seedObject(`org/${OTHER_ORG}/support/11-ffffffff-0000-4000-8000-000000000000.webp`);
        const { id } = closedWithFrame(120 * DAY, { frame_path: foreign });
        await runSupportFrames(T0);
        expect(row(id).frame_path).toBeNull();
        expect(world.objects.has(foreign)).toBe(true);
    });

    it('a storage remove that fails leaves the claim and its event (the media GC collects the object)', async () => {
        const { id, key } = closedWithFrame(120 * DAY);
        world.beforeRun = (call) => { if (call.table === 'support_report_events' && call.verb === 'insert') { world.beforeRun = null; world.storageFails = true; } };
        const r = await runSupportFrames(T0);
        expect(r).toMatchObject({ deleted: 1, removed: 0, failed: true });
        expect(row(id).frame_path).toBeNull();
        expect(deletedEvents()).toHaveLength(1);
        world.storageFails = false;
        expect(world.objects.has(key)).toBe(true);
    });
});

describe('a merged report closes with its root', () => {
    // The org's answer stamps closed_at on the root alone; the reporter reads the child closed with it (detail.ts).
    const mergedInto = (rootId: string) => closedWithFrame(null, { merged_into: rootId, state: 'with_org' });

    it('90 days after its root closed, the merged report\'s picture goes: object, path, one event; the words stay', async () => {
        const root = closedWithFrame(120 * DAY, { frame_path: null });
        const child = mergedInto(root.id);
        const r = await runSupportFrames(T0);
        expect(r).toMatchObject({ deleted: 1, removed: 1, failed: false });
        expect(row(child.id)).toMatchObject({ frame_path: null, frame_deleted_at: iso(T0), words: 'The words stay', closed_at: null });
        expect(world.objects.has(child.key)).toBe(false);
        expect(deletedEvents().map((e) => e.report_id)).toEqual([child.id]);
        expect(gate.lines).toEqual([expect.objectContaining({ organizationId: ORG, count: 1 })]);
    });

    it('a root closed 89 days ago, and one still open, keep their merged reports\' pictures', async () => {
        const young = mergedInto(closedWithFrame(89 * DAY, { frame_path: null }).id);
        const open = mergedInto(closedWithFrame(null, { frame_path: null }).id);
        expect(await runSupportFrames(T0)).toMatchObject({ deleted: 0, removed: 0 });
        for (const c of [young, open]) {
            expect(row(c.id).frame_path).toBe(c.key);
            expect(world.objects.has(c.key)).toBe(true);
        }
    });

    it('a root reopened between the read and the claim puts the path back and keeps the object', async () => {
        const root = closedWithFrame(120 * DAY, { frame_path: null });
        const child = mergedInto(root.id);
        world.beforeRun = (call) => {
            if (call.table === 'support_reports' && call.verb === 'update' && call.patch?.frame_path === null && call.filters.some((f) => f.startsWith('merged_into='))) {
                world.beforeRun = null;
                Object.assign(row(root.id), { closed_at: null, state: 'with_org' });
            }
        };
        const r = await runSupportFrames(T0);
        expect(r.deleted).toBe(0);
        expect(row(child.id)).toMatchObject({ frame_path: child.key, frame_deleted_at: null });
        expect(world.objects.has(child.key)).toBe(true);
        expect(deletedEvents()).toEqual([]);
    });

    it('a second run deletes nothing again', async () => {
        mergedInto(closedWithFrame(120 * DAY, { frame_path: null }).id);
        await runSupportFrames(T0);
        expect(await runSupportFrames(T0 + 1000)).toMatchObject({ deleted: 0, removed: 0 });
        expect(deletedEvents()).toHaveLength(1);
    });
});
