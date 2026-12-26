import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb, Row } from './fixtures/intelWriteDb';

// =============================================================================
// Intelligence's sweeps are claim-first: two replicas, one tick, one winner
// =============================================================================
// withCronLease FAILS OPEN, so two replicas can run intel_tick or intel_nightly at once. Every transition is a conditional
// UPDATE whose returned rows are the only ones a run tells, resolves, broadcasts or logs. One filing broadcast per
// bulletin, one owed notice per advisory and per bulletin, one closed task, one decay line per step, one sweep-log count
// each.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>>, resolves: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; }),
}));
// The world's holders (tests/fixtures/intelWorld.ts): verifiers LOW, HIGH, MANAGE; warrant:manage HIGH, MANAGE, ADMIN.
vi.mock('../lib/db/permissionHolders', () => {
    const holders = (permission: string): number[] => (permission === 'intel:manage' ? [14] : permission === 'intel:verify' ? [12, 13, 14] : permission === 'warrant:manage' ? [13, 14, 15] : [11, 12, 13, 14, 15]);
    return {
        usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({ ids: holders(permission), saturated: false })),
        userHoldsPermission: vi.fn(async (_org: string, id: number, permission: string) => holders(permission).includes(id)),
    };
});

const { runIntelTick, runIntelNightly } = await import('../lib/db/sweeps/intel');
const { ORG, seedWorld, subject, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const A1 = '00000000-0000-4000-8000-000000000401';
const B1 = '00000000-0000-4000-8000-000000000501';
const B2 = '00000000-0000-4000-8000-000000000502';
const T1 = '00000000-0000-4000-8000-000000000601';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();

const org = (id: string, over: Row = {}): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free', ...over,
});
const bulletin = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: 'Pirates', body: 'At Yela.', threat_level: 'hostile', location: null, created_by_id: 13,
    classification_level: 0, duration_minutes: 60, expires_at: at(NOW - HOUR), created_at: at(NOW - 2 * HOUR), filed_at: null,
    renewals: 0, renewals_unsighted: 0, last_renewed_at: null, indefinite_flagged_at: null, subject_id: null,
    source_organization_id: null, source_organization_name: null, source_feed_id: null, ...over,
});

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    seedWorld(h.db, {
        organizations: [org(ORG)],
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_subjects: [subject(S1, 'Target', { stale_at: at(NOW - HOUR) })],
    });
});

const bulletinEmits = () => h.db.emits.filter((e) => e.event === 'bulletin_update');
const logLines = () => h.db.rows('sweep_actions');

describe('intel_tick: two replicas file each ended bulletin once', () => {
    it('one filing, one ended signal, one count line; the flagged one\'s owed work closes once', async () => {
        h.db.tables.intel_bulletins = [bulletin(B1), bulletin(B2, { indefinite_flagged_at: at(NOW - DAY) })];
        const [a, b] = await Promise.all([runIntelTick(NOW), runIntelTick(NOW)]);
        expect(a.filed + b.filed).toBe(2);
        expect(h.db.rows('intel_bulletins').map((r) => r.filed_at)).toEqual([at(NOW), at(NOW)]);
        expect(bulletinEmits().map((e) => e.payload).sort((x, y) => String(x.bulletinId).localeCompare(String(y.bulletinId))))
            .toEqual([{ bulletinId: B1, kind: 'ended' }, { bulletinId: B2, kind: 'ended' }]);
        expect(h.resolves.filter((r) => r.source === 'intel_bulletin')).toEqual([
            expect.objectContaining({ sourceId: B2, resolvedBy: { by: 'system', reason: 'expired' }, signal: 'audience', signalAudience: { permission: 'intel:view' } }),
        ]);
        expect(logLines()).toEqual([expect.objectContaining({ organization_id: ORG, job: 'intel_tick', subject: 'intel_bulletins', outcome: 'expired', count: 2, record_id: null })]);
    });

    it('the stale subject is recomputed and its mark cleared, however many replicas ask', async () => {
        await Promise.all([runIntelTick(NOW), runIntelTick(NOW)]);
        expect(h.db.rows('intel_subjects')[0].stale_at).toBeNull();
        expect(h.db.rows('intel_standings')).toHaveLength(1);
    });
});

describe('intel_nightly: two replicas, one owed notice per item, one closed task, one decay line per step', () => {
    it('raises a due review once, a bulletin that needs a window once, closes a task once', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR), classification_level: 1 })];
        h.db.tables.intel_bulletins = [bulletin(B1, { duration_minutes: 0, expires_at: '9999-12-31T23:59:59.000Z' })];
        h.db.tables.intel_collection_tasks = [{
            id: T1, organization_id: ORG, question: 'Still there?', priority: 'priority', window_starts_at: at(NOW - 2 * DAY),
            window_ends_at: at(NOW - HOUR), classification_level: 0, posted_by: 13, closed_at: null, closed_by: null, closed_reason: null,
        }];
        const [a, b] = await Promise.all([runIntelNightly(NOW), runIntelNightly(NOW)]);
        expect(a.reviewsFlagged + b.reviewsFlagged).toBe(1);
        expect(a.bulletinsFlagged + b.bulletinsFlagged).toBe(1);
        expect(a.tasksClosed + b.tasksClosed).toBe(1);
        expect(h.notices.filter((n) => n.source === 'intel_advisory').map((n) => n.sourceId)).toEqual([A1]);
        expect(h.notices.filter((n) => n.source === 'intel_bulletin').map((n) => n.sourceId)).toEqual([B1]);
        expect(h.db.rows('intel_collection_tasks')[0]).toMatchObject({ closed_at: at(NOW), closed_reason: 'expired', closed_by: null });
        expect(logLines().map((l) => [l.job, l.subject, l.outcome, l.count]).sort()).toEqual([
            ['intel_nightly', 'intel_bulletins', 'flagged', 1], ['intel_nightly', 'intel_bulletins', 'told', 3],
            ['intel_nightly', 'intel_collection_tasks', 'lapsed', 1],
            ['intel_nightly', 'warrants', 'flagged', 1], ['intel_nightly', 'warrants', 'told', 2],
        ].sort());
        // A second night raises nothing again: the flags stand until an officer acts.
        h.notices = [];
        await runIntelNightly(NOW + DAY);
        expect(h.notices).toEqual([]);
    });

    it("a row whose own path stepped since it was written is refreshed, and the step is logged once (cause decay)", async () => {
        const step = at(NOW - DAY);
        h.db.tables.intel_standings = [{
            subject_id: S1, organization_id: ORG, score: 6, decay_words: ['hostile', 'caution'], decay_at: [at(NOW - 10 * DAY), step],
            override_word: null, confidence: 'confirmed', reporters: 3, lines: [], max_level: 2, markers: [7], clock_at: null, held: false,
            rev: 0, computed_at: at(NOW - 5 * DAY),
        }];
        h.db.rows('intel_subjects')[0].stale_at = null;
        await Promise.all([runIntelNightly(NOW), runIntelNightly(NOW)]);
        const decay = h.db.rows('intel_standing_changes').filter((c) => c.cause === 'decay');
        expect(decay).toEqual([expect.objectContaining({ from_word: 'hostile', to_word: 'caution', at: step, cause_max_level: 2, cause_markers: [7], by: null })]);
        expect(Number(h.db.rows('intel_standings')[0].rev)).toBeGreaterThan(0);
        // Refreshed, the row has no step left to log: a later night logs nothing more.
        await runIntelNightly(NOW + HOUR);
        expect(h.db.rows('intel_standing_changes').filter((c) => c.cause === 'decay')).toHaveLength(1);
    });
});

describe('intel_nightly: the bulletin claim holds the needs-a-window rule', () => {
    it('a bulletin renewed between the read and the claim is not flagged, and nobody is owed it', async () => {
        const WEEKS = 14 * 24 * 60;
        h.db.tables.intel_bulletins = [bulletin(B1, { duration_minutes: WEEKS, created_at: at(NOW - HOUR), expires_at: at(NOW - HOUR + WEEKS * 60_000) })];
        h.db.beforeWrite.push({
            table: 'intel_bulletins', verb: 'update', run: () => {
                Object.assign(h.db.rows('intel_bulletins')[0], { duration_minutes: 60, expires_at: at(NOW + HOUR), renewals: 1, last_renewed_at: at(NOW) });
            },
        });
        const res = await runIntelNightly(NOW);
        expect(res.bulletinsFlagged).toBe(0);
        expect(h.db.rows('intel_bulletins')[0].indefinite_flagged_at).toBeNull();
        expect(h.notices.filter((n) => n.source === 'intel_bulletin')).toEqual([]);
    });

    it('one left as it was is flagged and owed', async () => {
        const WEEKS = 14 * 24 * 60;
        h.db.tables.intel_bulletins = [bulletin(B1, { duration_minutes: WEEKS, created_at: at(NOW - HOUR), expires_at: at(NOW - HOUR + WEEKS * 60_000) })];
        const res = await runIntelNightly(NOW);
        expect(res.bulletinsFlagged).toBe(1);
        expect(h.notices.filter((n) => n.source === 'intel_bulletin').map((n) => n.sourceId)).toEqual([B1]);
    });
});
