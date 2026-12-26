// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The two readers of `warrants` that judged neither an advisory's level nor its caveats, before the hold that kept every
// advisory unclassified was lifted.
//
//   - THE LANDING FIGURE (lib/db/platform.ts getLandingStats, unauthenticated): its viewer is nobody, so it counts only
//     an Active advisory at level 0 with no caveat. A classified or caveated one is not even counted.
//   - THE CONSOLE PURGE (lib/db/purge.ts, target `warrants`, admin:data:purge): its preview counts, and its run
//     deletes, only the closed advisories the RUNNER clears by level and every caveat (intel:manage clears all; an
//     issuer gets no own leg here); the action hands the dispatcher's member as the runner. Its sibling target `intel`
//     (intel_reports) is judged the same way (verify HIGH): a decision record carries its subject's level and caveats
//     since.
//
// Against the row-store fake (tests/fixtures/consoleDb.ts), which evaluates the advisory reads' anti-join the way
// PostgREST does (an aliased caveat embed, filtered to the caveats not held, kept only when empty).
// =============================================================================

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 1),
}));

import { makeConsoleDb } from './fixtures/consoleDb';
import { previewPurge, runPurge } from '../lib/db/purge';
import { notify } from '../lib/db/notifications.js';
import { consoleActions } from '../api/actions/console';
import { intelReaderOf } from '../lib/intelReader';
import type { User } from '../types';

const ORG = '00000000-0000-4000-8000-000000000001';
const NOW = Date.UTC(2026, 9, 3, 12, 0, 0);
const OLD = new Date(NOW - 400 * 86_400_000).toISOString();

routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

const advisory = (id: string, status: string, level: number, over: Row = {}): Row => ({
    id, organization_id: ORG, status, classification_level: level, issued_by: 3, updated_at: OLD, created_at: OLD, ...over,
});
const caveat = (warrant_id: string, marker_id: number): Row => ({ warrant_id, marker_id, organization_id: ORG });

const purgeWorld = (): Row[] => [
    advisory('p0', 'Cancelled', 0),
    advisory('p0-held-caveat', 'Claimed', 0),
    advisory('p3', 'Cancelled', 3, { issued_by: 7 }),
    advisory('p1-unheld-caveat', 'Cancelled', 1),
];
/** The runner: level 2, holds caveat 7 (not 8). */
const RUNNER = { id: 7, permissions: ['admin:data:purge'], clearanceLevel: { level: 2 }, limitingMarkers: [{ id: 7 }] };

describe('the console purge takes only the advisories its runner clears', () => {
    beforeEach(() => {
        h.db = makeConsoleDb({
            warrants: purgeWorld(),
            warrant_notes: [],
            warrant_limiting_markers: [caveat('p0-held-caveat', 7), caveat('p1-unheld-caveat', 8)],
        });
    });

    it('the preview counts by the runner\'s level and caveats; the run deletes exactly those', async () => {
        const runner = intelReaderOf(RUNNER);
        const p = await previewPurge(ORG, 'warrants', 90, NOW, runner);
        expect(p.count).toBe(2);
        expect(p.phrase).toBe('PURGE 2 ADVISORIES');
        const r = await runPurge(ORG, 7, 'warrants', 90, p.phrase, NOW, runner);
        expect(r).toMatchObject({ confirmed: 2, deleted: 2 });
        expect(h.db.rows('warrants').map((w) => w.id).sort()).toEqual(['p1-unheld-caveat', 'p3']);
    });

    it('above the runner\'s level is never counted, even when they issued it (no own leg)', async () => {
        h.db.tables.warrants = [advisory('p3', 'Cancelled', 3, { issued_by: 7 })];
        h.db.tables.warrant_limiting_markers = [];
        expect((await previewPurge(ORG, 'warrants', 90, NOW, intelReaderOf(RUNNER))).count).toBe(0);
    });

    it('a caveat the runner does not hold is never counted', async () => {
        h.db.tables.warrants = [advisory('p1-unheld-caveat', 'Cancelled', 1)];
        expect((await previewPurge(ORG, 'warrants', 90, NOW, intelReaderOf(RUNNER))).count).toBe(0);
    });

    it('intel:manage clears every level and caveat; no runner is nobody (level 0, nothing held)', async () => {
        expect((await previewPurge(ORG, 'warrants', 90, NOW, intelReaderOf({ ...RUNNER, permissions: ['admin:data:purge', 'intel:manage'] }))).count).toBe(4);
        expect((await previewPurge(ORG, 'warrants', 90, NOW)).count).toBe(1);
    });

    // Review (correctness) MEDIUM: the seeded Admin holds intel:manage, so it is the usual runner and is never judged.
    it('"are kept" is said only to a runner the purge judges: an intel:manage runner is told nothing it then deletes', async () => {
        const kept = 'Advisories above your clearance, or under a caveat you do not hold, are kept';
        expect((await previewPurge(ORG, 'warrants', 90, NOW, intelReaderOf(RUNNER))).survives).toEqual(['Intel reports filed from them are kept', kept]);
        expect((await previewPurge(ORG, 'warrants', 90, NOW)).survives).toContain(kept);
        const admin = intelReaderOf({ id: 7, permissions: ['admin:data:purge', 'intel:manage'] });
        const p = await previewPurge(ORG, 'warrants', 90, NOW, admin);
        expect(p.survives).toEqual(['Intel reports filed from them are kept']);
        expect(p.count).toBe(4);
        expect((await runPurge(ORG, 7, 'warrants', 90, p.phrase, NOW, admin)).deleted).toBe(4);
        expect(h.db.rows('warrants')).toEqual([]);
        // Another target is never told it.
        h.db.tables.service_requests = [];
        expect((await previewPurge(ORG, 'requests', 90, NOW, intelReaderOf(RUNNER))).survives).not.toContain(kept);
    });

    it('the actions judge the dispatcher\'s member, on the preview and the run', async () => {
        const payload = { organizationId: ORG, userId: 7, user: RUNNER as unknown as User, target: 'warrants', olderThanDays: 90 };
        const p = await consoleActions['admin:data_purge_preview'](payload);
        expect(p.count).toBe(2);
        const r = await consoleActions['admin:data_purge']({ ...payload, phrase: p.phrase });
        expect(r.deleted).toBe(2);
        expect(h.db.rows('warrants').map((w) => w.id).sort()).toEqual(['p1-unheld-caveat', 'p3']);
    });
});

// Verify HIGH (the purge's sibling): the `intel` target judges its runner as `warrants` does.
const report = (id: string, level: number, over: Row = {}): Row => ({
    id, organization_id: ORG, classification_level: level, record_kind: 'report', review_state: 'accepted', created_at: OLD, created_by_id: 3, ...over,
});
const reportWorld = (): Row[] => [
    report('r0', 0),
    report('r0-held-caveat', 0),
    report('r3', 3, { created_by_id: 7 }),
    report('d-unheld-caveat', 2, { record_kind: 'decision' }),
];
const reportCaveat = (report_id: string, marker_id: number): Row => ({ report_id, marker_id });

describe('the console purge takes only the intel reports its runner clears', () => {
    beforeEach(() => {
        h.db = makeConsoleDb({
            intel_reports: reportWorld(),
            intel_report_limiting_markers: [reportCaveat('r0-held-caveat', 7), reportCaveat('d-unheld-caveat', 8)],
            intel_report_questions: [],
        });
    });

    it('the preview counts by the runner\'s level and caveats; the run deletes exactly those, a filer above it keeps theirs', async () => {
        const runner = intelReaderOf(RUNNER);
        const p = await previewPurge(ORG, 'intel', 90, NOW, runner);
        expect(p).toMatchObject({ count: 2, phrase: 'PURGE 2 REPORTS' });
        expect(p.cascade.find((c) => c.table === 'intel_report_limiting_markers')?.count).toBe(1);
        const r = await runPurge(ORG, 7, 'intel', 90, p.phrase, NOW, runner);
        expect(r).toMatchObject({ confirmed: 2, deleted: 2 });
        expect(h.db.rows('intel_reports').map((x) => x.id).sort()).toEqual(['d-unheld-caveat', 'r3']);
    });

    it('no runner is nobody (level 0, nothing held); intel:manage on the request board clears every level and caveat', async () => {
        expect((await previewPurge(ORG, 'intel', 90, NOW)).count).toBe(1);
        const admin = intelReaderOf({ ...RUNNER, permissions: ['admin:data:purge', 'intel:manage', 'request:dispatch'] });
        const p = await previewPurge(ORG, 'intel', 90, NOW, admin);
        expect(p.count).toBe(4);
        expect((await runPurge(ORG, 7, 'intel', 90, p.phrase, NOW, admin)).deleted).toBe(4);
        expect(h.db.rows('intel_reports')).toEqual([]);
    });

    it('"are kept" is said only to a runner the purge judges, in the reports\' own words', async () => {
        const kept = 'Reports above your clearance, or under a caveat you do not hold, are kept';
        expect((await previewPurge(ORG, 'intel', 90, NOW, intelReaderOf(RUNNER))).survives).toEqual([
            'Advisories and bulletins are kept · they are separate records', 'Reports still waiting for review are kept', kept,
            'Decisions from the request board are kept',
        ]);
        const admin = intelReaderOf({ id: 7, permissions: ['admin:data:purge', 'intel:manage', 'request:dispatch'] });
        expect((await previewPurge(ORG, 'intel', 90, NOW, admin)).survives).toEqual([
            'Advisories and bulletins are kept · they are separate records', 'Reports still waiting for review are kept',
        ]);
        expect((await previewPurge(ORG, 'warrants', 90, NOW, intelReaderOf(RUNNER))).survives).not.toContain(kept);
    });

    it('a decision record is the request board one: a runner off the board never counts or deletes one, intel:manage included', async () => {
        const offBoard = intelReaderOf({ ...RUNNER, permissions: ['admin:data:purge', 'intel:manage'] });
        const p = await previewPurge(ORG, 'intel', 90, NOW, offBoard);
        expect(p.count).toBe(3);
        expect((await runPurge(ORG, 7, 'intel', 90, p.phrase, NOW, offBoard)).deleted).toBe(3);
        expect(h.db.rows('intel_reports').map((x) => x.id)).toEqual(['d-unheld-caveat']);
        // The other holders are told what the runner could read went, never that all of them went.
        expect(vi.mocked(notify).mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Intel reports older than 90 days that the person who ran it could read.' });
        // On the board, holding its caveat: the runner clears it, and it goes.
        const board = intelReaderOf({ ...RUNNER, permissions: ['admin:data:purge', 'request:triage'], limitingMarkers: [{ id: 8 }] });
        const q = await previewPurge(ORG, 'intel', 90, NOW, board);
        expect(q.count).toBe(1);
        expect((await runPurge(ORG, 7, 'intel', 90, q.phrase, NOW, board)).deleted).toBe(1);
        expect(h.db.rows('intel_reports')).toEqual([]);
        // A judged run that left nothing of any kind is told in the same words: what is left is never counted for them.
        expect(vi.mocked(notify).mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Intel reports older than 90 days that the person who ran it could read.' });
    });

    // Review HIGH: the other holders' notice is not judged against them, so it must not turn on what a judged run left. A
    // level-0 runner on the board runs the same purge in two worlds, one with a level-5 report beside it: the same words.
    it('a judged run tells the other holders the same words whether or not a record above the runner is left', async () => {
        const runner = intelReaderOf({ ...RUNNER, permissions: ['admin:data:purge', 'request:triage'] });
        const noticeIn = async (world: Row[], target: 'intel' | 'warrants'): Promise<{ to: unknown; body: string }> => {
            h.db = makeConsoleDb({ intel_reports: world.filter((r) => 'record_kind' in r), warrants: world.filter((r) => 'status' in r),
                intel_report_limiting_markers: [], warrant_limiting_markers: [], intel_report_questions: [] });
            vi.mocked(notify).mockClear();
            const p = await previewPurge(ORG, target, 90, NOW, runner);
            expect(p.count).toBe(1);
            await runPurge(ORG, 7, target, 90, p.phrase, NOW, runner);
            return vi.mocked(notify).mock.calls.at(-1)?.[0] as unknown as { to: unknown; body: string };
        };
        const alone = await noticeIn([report('r0', 0)], 'intel');
        const beside = await noticeIn([report('r0', 0), report('r5', 5)], 'intel');
        expect(beside).toEqual(alone);
        expect(beside).toMatchObject({ to: { permission: 'admin:data:purge' }, body: 'Intel reports older than 90 days that the person who ran it could read.' });
        const closed = (id: string, level: number) => advisory(id, 'Cancelled', level);
        expect(await noticeIn([closed('a0', 0), closed('a5', 5)], 'warrants')).toEqual(await noticeIn([closed('a0', 0)], 'warrants'));
        // A runner the purge does not judge (intel:manage on the board) is told all of them went.
        const admin = intelReaderOf({ ...RUNNER, permissions: ['admin:data:purge', 'intel:manage', 'request:dispatch'] });
        h.db = makeConsoleDb({ intel_reports: [report('r0', 0), report('r5', 5)], intel_report_limiting_markers: [], intel_report_questions: [] });
        const q = await previewPurge(ORG, 'intel', 90, NOW, admin);
        await runPurge(ORG, 7, 'intel', 90, q.phrase, NOW, admin);
        expect(vi.mocked(notify).mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Intel reports older than 90 days.' });
    });

    it('the actions judge the dispatcher\'s member: a level-0 runner without intel:manage takes only the level-0 report with no caveat', async () => {
        const runner = { id: 6, permissions: ['admin:data:purge'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
        const payload = { organizationId: ORG, userId: 6, user: runner as unknown as User, target: 'intel', olderThanDays: 90 };
        const p = await consoleActions['admin:data_purge_preview'](payload);
        expect(p.count).toBe(1);
        const r = await consoleActions['admin:data_purge']({ ...payload, phrase: p.phrase });
        expect(r.deleted).toBe(1);
        expect(h.db.rows('intel_reports').map((x) => x.id).sort()).toEqual(['d-unheld-caveat', 'r0-held-caveat', 'r3']);
    });
});
