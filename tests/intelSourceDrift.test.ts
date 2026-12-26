import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb, Row } from './fixtures/intelWriteDb';

// =============================================================================
// Per non-blocked source, over 90 days: the subjects its decided records and our own accepted records both name; on each,
// it agrees when our officers accepted at least as many of its records there as they rejected. 10 shared subjects or
// more: the rate is written (else null, "Not enough overlap"); under 50% the tier drops one step (Trusted to Accepted to
// Review, never below Review, never raised), with drift_reason and drifted_at, the source's subjects marked stale and
// intel:manage told (bell only, generic). A second run, or a second replica, lowers nothing again and tells nobody.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [14], notificationIds: [1] }; }),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/db/permissionHolders', () => {
    const holders = (permission: string): number[] => (permission === 'intel:manage' ? [14] : [12, 13, 14]);
    return {
        usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({ ids: holders(permission), saturated: false })),
        userHoldsPermission: vi.fn(async (_org: string, id: number, permission: string) => holders(permission).includes(id)),
    };
});

const { runIntelNightly, measureAgreement, driftedTier, AGREEMENT_MIN_OVERLAP } = await import('../lib/db/sweeps/intel');
const { ORG, seedWorld, subject, record } = await import('./fixtures/intelWorld');
const { agreementWords } = await import('../components/views/intel/flowsModel');

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-01T03:40:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();
const PARTNER = '00000000-0000-4000-8000-00000000cccc';
const FEED = '00000000-0000-4000-8000-0000000fee01';
const TIER = '00000000-0000-4000-8000-0000000071e1';
const FEED_TIER = '00000000-0000-4000-8000-0000000071e2';
const sid = (n: number) => `00000000-0000-4000-8000-${String(100 + n).padStart(12, '0')}`;
const rid = (n: number) => `00000000-0000-4000-8000-${String(5000 + n).padStart(12, '0')}`;

const org = (): Row => ({ id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free' });
const tier = (over: Row = {}): Row => ({
    id: TIER, organization_id: ORG, partner_organization_id: PARTNER, feed_id: null, tier: 'trusted', set_by: 14, set_at: at(NOW - 200 * DAY),
    drift_reason: null, drifted_at: null, agreement_rate: null, agreement_overlap: null, agreement_at: null, ...over,
});

let n = 0;
/** Our own accepted record on subject i, and the partner's record on it, decided as told. */
function shared(i: number, theirs: 'accepted' | 'rejected', over: Row = {}): Row[] {
    return [
        record(rid(n++), sid(i), { review_state: 'accepted', created_at: at(NOW - 10 * DAY) }),
        record(rid(n++), sid(i), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: theirs, created_at: at(NOW - 9 * DAY), ...over }),
    ];
}
/** `agree` subjects where we accepted theirs, `disagree` where we rejected it. */
const world = (agree: number, disagree: number): Row[] => [
    ...Array.from({ length: agree }, (_, i) => shared(i, 'accepted')).flat(),
    ...Array.from({ length: disagree }, (_, i) => shared(agree + i, 'rejected')).flat(),
];
const subjects = (count: number): Row[] => Array.from({ length: count }, (_, i) => subject(sid(i), `S${i}`));

function seed(records: Row[], tiers: Row[] = [tier()], extra: Record<string, Row[]> = {}) {
    seedWorld(h.db, {
        organizations: [org()],
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_subjects: subjects(30),
        intel_reports: records,
        intel_source_tiers: tiers,
        trusted_intel_feeds: [{ id: FEED, organization_id: ORG, partner_organization_id: PARTNER, label: 'Their feed' }],
        ...extra,
    });
}
const tierRow = (id = TIER) => h.db.rows('intel_source_tiers').find((t) => t.id === id) as Row;
const driftNotices = () => h.notices.filter((x) => x.type === 'intel_source_drifted');

beforeEach(() => { h.notices = []; n = 0; });

describe('the measure (pure)', () => {
    it('counts shared subjects only, agrees on accepted at least as often as rejected, and gives no rate under 10', () => {
        const ours = new Set(['a', 'b', 'c']);
        expect(measureAgreement(ours, [
            { subjectId: 'a', accepted: true }, { subjectId: 'a', accepted: false },
            { subjectId: 'b', accepted: false }, { subjectId: 'z', accepted: true },
        ])).toEqual({ overlap: 2, agreed: 1, rate: null });
        const many = new Set(Array.from({ length: AGREEMENT_MIN_OVERLAP }, (_, i) => `s${i}`));
        const facts = [...many].map((s, i) => ({ subjectId: s, accepted: i < 3 }));
        expect(measureAgreement(many, facts)).toEqual({ overlap: 10, agreed: 3, rate: 0.3 });
    });

    it('one step down, never below Review, never from Blocked, never up', () => {
        expect(driftedTier('trusted')).toBe('accepted');
        expect(driftedTier('accepted')).toBe('review');
        expect(driftedTier('review')).toBeNull();
        expect(driftedTier('blocked')).toBeNull();
    });
});

describe('intel_nightly: agreement written, drift claim-first', () => {
    it('writes the rate and overlap for a source that agrees, and lowers nothing', async () => {
        seed(world(8, 3));
        const r = await runIntelNightly(NOW);
        expect(r.sourcesMeasured).toBe(1);
        expect(r.sourcesDrifted).toBe(0);
        expect(tierRow()).toMatchObject({ tier: 'trusted', agreement_overlap: 11, agreement_rate: 0.7273, agreement_at: at(NOW), drifted_at: null });
        expect(driftNotices()).toEqual([]);
    });

    it('under 10 shared subjects writes no rate ("Not enough overlap"), whatever it agreed on, but the overlap and the time', async () => {
        seed(world(1, 8), [tier({ agreement_rate: 0.9, agreement_overlap: 20, agreement_at: at(NOW - DAY) })]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'trusted', agreement_rate: null, agreement_overlap: 9, agreement_at: at(NOW) });
        expect(driftNotices()).toEqual([]);
    });

    it('a source never measured reads apart from one measured under 10 shared subjects (never a confident answer for could not tell)', async () => {
        const figures = () => ({ rate: tierRow().agreement_rate, overlap: tierRow().agreement_overlap, at: tierRow().agreement_at });
        // Eleven shared subjects on file, but the nightly reached its deadline before the measure.
        seed(world(8, 3));
        expect((await runIntelNightly(NOW, { deadlineMs: 0 })).deferred).toBe(true);
        const never = figures();
        expect(never).toEqual({ rate: null, overlap: null, at: null });
        // Measured: two shared subjects.
        seed(world(2, 0));
        await runIntelNightly(NOW);
        const underTen = figures();
        expect(underTen).toEqual({ rate: null, overlap: 2, at: at(NOW) });
        // Measured with none shared at all is still a measure.
        seed([]);
        await runIntelNightly(NOW);
        expect(figures()).toEqual({ rate: null, overlap: 0, at: at(NOW) });
        // Sources draws them apart.
        const words = (f: { rate: unknown; overlap: unknown; at: unknown }) => agreementWords({ agreementRate: f.rate as number | null, agreementOverlap: f.overlap as number | null, agreementAt: f.at as string | null });
        expect(words(never)).toBe('Not measured yet');
        expect(words(underTen)).toBe('Not enough overlap (2 shared)');
        expect(words({ rate: 0.7273, overlap: 11, at: at(NOW) })).toBe('73% agreed over 11 subjects');
        // A caller that reads no time (the partner record's rate alone) keeps the plain words.
        expect(agreementWords({ agreementRate: null, agreementOverlap: null })).toBe('Not enough overlap');
    });

    it('the release-day carry is no officer decision: twelve subjects carried from v15, ours and the partner\'s, measure nothing', async () => {
        // 024 section 11: every report on file accepted at the paste (accepted_at = created_at, no officer), its v15 threat kept
        // in carried_threat; a partner's import marked ext.
        const created = at(NOW - 30 * DAY);
        const carried: Row[] = [];
        for (let i = 0; i < 12; i++) {
            carried.push(record(rid(n++), sid(i), { origin: 'v15', review_state: 'accepted', accepted_at: created, accepted_by: null, carried_threat: 'medium', created_at: created }));
            carried.push(record(rid(n++), sid(i), { origin: 'ext', created_by_id: null, source_feed_id: FEED, review_state: 'accepted', accepted_at: created, accepted_by: null, carried_threat: 'low', created_at: created }));
        }
        seed(carried, [tier({ tier: 'accepted', set_by: null, set_at: at(NOW - 19 * DAY) })]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ agreement_rate: null, agreement_overlap: 0 });
        // Nor does the carry dilute what officers decided in the same window: 3 agreed of 12 still drifts, with the partner's
        // carried records on the nine subjects where an officer rejected theirs, and twelve more subjects carried on both sides.
        const carryAgreeing: Row[] = [];
        for (let i = 3; i < 12; i++) {
            carryAgreeing.push(record(rid(n++), sid(i), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'accepted', accepted_at: created, accepted_by: null, carried_threat: 'low', created_at: created }));
        }
        for (let i = 12; i < 24; i++) {
            carryAgreeing.push(record(rid(n++), sid(i), { origin: 'v15', review_state: 'accepted', accepted_at: created, accepted_by: null, carried_threat: 'high', created_at: created }));
            carryAgreeing.push(record(rid(n++), sid(i), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'accepted', accepted_at: created, accepted_by: null, carried_threat: 'high', created_at: created }));
        }
        seed([...world(3, 9), ...carryAgreeing]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'accepted', agreement_rate: 0.25, agreement_overlap: 12 });
        // Our carried record is not what we confirmed: a partner record an officer rejected on a subject we know only from the
        // carry overlaps nothing, so it lowers nothing.
        const onlyCarriedOurs: Row[] = [];
        for (let i = 0; i < 12; i++) {
            onlyCarriedOurs.push(record(rid(n++), sid(i), { origin: 'v15', review_state: 'accepted', accepted_at: created, accepted_by: null, carried_threat: 'medium', created_at: created }));
            onlyCarriedOurs.push(record(rid(n++), sid(i), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'rejected', rejected_by: 12, rejected_at: at(NOW - DAY), rejected_reason: 'No.', created_at: at(NOW - 2 * DAY) }));
        }
        seed(onlyCarriedOurs);
        expect((await runIntelNightly(NOW)).sourcesDrifted).toBe(0);
        expect(tierRow()).toMatchObject({ tier: 'trusted', agreement_rate: null, agreement_overlap: 0 });
    });

    it('under 50% across 10 or more: one tier down, the reason and time written, its subjects stale, intel:manage told once', async () => {
        seed(world(3, 9));
        const r = await runIntelNightly(NOW);
        expect(r.sourcesDrifted).toBe(1);
        expect(tierRow()).toMatchObject({
            tier: 'accepted', drifted_at: at(NOW), agreement_rate: 0.25, agreement_overlap: 12,
            drift_reason: 'Lowered from Trusted: agreed with what we confirmed on 3 of 12 shared subjects in 90 days.',
        });
        // Its subjects are recomputed by the tick (the tier moved their weight); a subject it never named is not.
        const stale = h.db.rows('intel_subjects').filter((s) => s.stale_at !== null).map((s) => s.id);
        expect(stale.sort()).toEqual(Array.from({ length: 12 }, (_, i) => sid(i)).sort());
        expect(driftNotices()).toEqual([expect.objectContaining({
            organizationId: ORG, to: { permission: 'intel:manage' }, kind: 'fyi', push: false, link: '?view=intel&page=sources',
            title: 'A source dropped a tier', signal: 'audience', signalAudience: { permission: 'intel:manage' },
        })]);
        // Generic: no source, rate or reason on the bell.
        expect(JSON.stringify(driftNotices())).not.toMatch(/Trusted|12|25%|0\.25|cccc/);
        expect(h.db.rows('sweep_actions').filter((l) => l.subject === 'intel_source_tiers').map((l) => [l.outcome, l.count]).sort())
            .toEqual([['advanced', 1], ['counted', 1], ['told', 1]]);
    });

    it('is idempotent: two replicas, then a second night, lower it once and tell once', async () => {
        seed(world(3, 9));
        const [a, b] = await Promise.all([runIntelNightly(NOW), runIntelNightly(NOW)]);
        expect(a.sourcesDrifted + b.sourcesDrifted).toBe(1);
        await runIntelNightly(NOW + DAY);
        expect(tierRow()).toMatchObject({ tier: 'accepted', drifted_at: at(NOW) });
        expect(driftNotices()).toHaveLength(1);
        // The measure itself is written again each night (the same figures).
        expect(tierRow()).toMatchObject({ agreement_rate: 0.25, agreement_overlap: 12, agreement_at: at(NOW + DAY) });
    });

    it('never below Review, never raised, never a blocked source; a feed of its own is measured on its own records', async () => {
        const feedTier = tier({ id: FEED_TIER, partner_organization_id: null, feed_id: FEED, tier: 'review' });
        seed(world(3, 9), [tier({ tier: 'review' })]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'review', drifted_at: null, agreement_rate: 0.25 });
        expect(driftNotices()).toEqual([]);

        seed(world(10, 0), [tier({ tier: 'review' })]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'review', agreement_rate: 1 });

        seed(world(3, 9), [tier({ tier: 'blocked' })]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'blocked', agreement_rate: null, drifted_at: null });

        // A feed with no partner org: only its own records (source_feed_id) count.
        seed([...world(3, 9).map((r) => (r.origin === 'ext' ? { ...r, source_organization_id: null, source_feed_id: FEED } : r))], [feedTier]);
        await runIntelNightly(NOW);
        expect(tierRow(FEED_TIER)).toMatchObject({ tier: 'review', agreement_rate: 0.25, agreement_overlap: 12 });
    });

    it('counts only our own accepted records and the partner\'s decided ones inside 90 days', async () => {
        const noise: Row[] = [];
        for (let i = 12; i < 20; i++) {
            // Older than 90 days, waiting for review, a decision record, another org's, and a subject only they name.
            noise.push(...shared(i, 'rejected', { created_at: at(NOW - 120 * DAY) }).map((r) => ({ ...r, created_at: at(NOW - 120 * DAY) })));
        }
        noise.push(record(rid(900), sid(25), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'rejected', created_at: at(NOW - DAY) }));
        noise.push(...shared(26, 'rejected').map((r) => (r.origin === 'ext' ? { ...r, review_state: 'unverified' } : r)));
        noise.push(...shared(27, 'rejected').map((r) => ({ ...r, record_kind: 'decision' })));
        // Our "own" record that is a partner's import written local but authorless is not ours.
        noise.push(record(rid(901), sid(28), { review_state: 'accepted', created_by_id: null, origin: 'ext', created_at: at(NOW - DAY) }));
        noise.push(record(rid(902), sid(28), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'rejected', created_at: at(NOW - DAY) }));
        seed([...world(8, 3), ...noise]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'trusted', agreement_overlap: 11, agreement_rate: 0.7273 });
    });

    it('a tier set by hand between the read and the claim is never overwritten (a drift never raises one)', async () => {
        seed(world(3, 9));
        h.db.beforeWrite.push({ table: 'intel_source_tiers', verb: 'update', run: () => {
            const t = h.db.tables.intel_source_tiers.find((r) => r.id === TIER) as Row;
            t.tier = 'review';
            t.drifted_at = null;
        } });
        const r = await runIntelNightly(NOW);
        expect(r.sourcesDrifted).toBe(0);
        expect(tierRow()).toMatchObject({ tier: 'review', drifted_at: null, agreement_rate: 0.25 });
        expect(driftNotices()).toEqual([]);
    });

    it('a tier set by hand starts a fresh window: the evidence it overruled lowers it neither again nor before 90 days', async () => {
        seed(world(3, 9));
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ tier: 'accepted', drifted_at: at(NOW) });
        // The officer puts it back the next morning (setSourceTier's own write).
        Object.assign(tierRow(), { tier: 'trusted', set_by: 14, set_at: at(NOW + 6 * 3_600_000), drift_reason: null, drifted_at: null });
        await runIntelNightly(NOW + DAY);
        expect(tierRow()).toMatchObject({ tier: 'trusted', drifted_at: null, agreement_rate: 0.25 });
        expect(driftNotices()).toHaveLength(1);
        // A tier set by hand 89 days ago does not drift; one set 91 days ago does.
        seed(world(3, 9), [tier({ set_at: at(NOW - 89 * DAY) })]);
        expect((await runIntelNightly(NOW)).sourcesDrifted).toBe(0);
        seed(world(3, 9), [tier({ set_at: at(NOW - 91 * DAY) })]);
        expect((await runIntelNightly(NOW)).sourcesDrifted).toBe(1);
    });

    it('a tier re-set by hand between the read and the claim, to the same tier, is never lowered', async () => {
        seed(world(3, 9));
        h.db.beforeWrite.push({ table: 'intel_source_tiers', verb: 'update', run: () => {
            Object.assign(h.db.tables.intel_source_tiers.find((r) => r.id === TIER) as Row, { set_at: at(NOW), drift_reason: null, drifted_at: null });
        } });
        expect((await runIntelNightly(NOW)).sourcesDrifted).toBe(0);
        expect(tierRow()).toMatchObject({ tier: 'trusted', drifted_at: null });
        expect(driftNotices()).toEqual([]);
    });

    it('a record of ours with no author is not ours (an import written local), so it makes no overlap', async () => {
        const authorless = [
            record(rid(950), sid(29), { review_state: 'accepted', created_by_id: null, created_at: at(NOW - DAY) }),
            record(rid(951), sid(29), { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, review_state: 'rejected', created_at: at(NOW - DAY) }),
        ];
        seed([...world(8, 3), ...authorless]);
        await runIntelNightly(NOW);
        expect(tierRow()).toMatchObject({ agreement_overlap: 11 });
    });

    it('a failed read measures nothing for the org and lowers nothing (never a rate from part of the records)', async () => {
        seed(world(3, 9));
        h.db.failNext.push({ table: 'intel_reports', verb: 'select', error: { code: '57014', message: 'timeout' } });
        const r = await runIntelNightly(NOW);
        expect(r.failed).toBe(true);
        expect(tierRow()).toMatchObject({ tier: 'trusted', agreement_rate: null, drifted_at: null });
        expect(driftNotices()).toEqual([]);
    });
});
