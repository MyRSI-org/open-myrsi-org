// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb, Row, Call } from './fixtures/intelWriteDb';

// =============================================================================
// 16.0.6 perf: intel_tick's stale recompute reads one pre-read per chunk of orgs, not one read per org
// =============================================================================
// Every eligible org cost a stale read every five minutes, stale subjects or not (about 505 requests in the measured hour).
// Now one read per chunk of 100 orgs (`orgsWithStaleSubjects`) names the orgs holding a stale subject, and only those are
// read and recomputed. A pre-read that FAILED or came back FULL (its rows are subjects, not orgs, so a full page may leave an
// org out) walks every org of its chunk, as before: never "nothing stale". The pre-read and each org's page read apply ONE
// predicate (STALE_SUBJECT), so they cannot drift apart.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const { runIntelTick, orgsWithStaleSubjects, STALE_SUBJECT, INTEL_STALE_PAGE } = await import('../lib/db/sweeps/intel');
const { ORG, OTHER, seedWorld, subject } = await import('./fixtures/intelWorld');

const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const orgId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = (id: string): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free',
});
const subjectId = (n: number) => `00000000-0000-4000-8000-0000000${String(n).padStart(5, '0')}`;

function seed(orgs: string[], subjects: Row[] = []) {
    seedWorld(h.db, {
        organizations: orgs.map(org),
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_subjects: subjects,
        intel_bulletins: [],
    });
    h.db.tables.intel_clock = orgs.map((o) => ({ organization_id: o, decay_floor: '2026-01-01T00:00:00.000Z' }));
    h.db.calls = [];
}

/** The stale reads of one tick: the pre-reads (by `in`) and each org's page reads (by `eq`). */
const staleReads = () => h.db.calls.filter((c) => c.table === 'intel_subjects' && c.verb === 'select' && c.columns !== null
    && c.preds.some((p) => p.op === 'isnot' && p.col === 'stale_at'));
const preReads = () => staleReads().filter((c) => c.preds.some((p) => p.op === 'in' && p.col === 'organization_id'));
const orgReads = () => staleReads().filter((c) => c.preds.some((p) => p.op === 'eq' && p.col === 'organization_id'));
const orgOf = (c: Call) => c.preds.find((p) => p.op === 'eq' && p.col === 'organization_id')?.val;

beforeEach(() => { seed([ORG]); });

describe('an idle tick: one stale read per chunk of orgs, whatever the number of orgs', () => {
    it('150 eligible orgs and nothing stale: 2 pre-reads (two chunks), no org read (before: 150)', async () => {
        const orgs = Array.from({ length: 150 }, (_, i) => orgId(i + 1));
        seed(orgs);
        const out = await runIntelTick(NOW);
        expect(out.failed).toBe(false);
        expect(out.orgs).toBe(150);
        expect(preReads()).toHaveLength(2);
        expect(orgReads()).toHaveLength(0);
        // Each chunk at most 100 org ids (the URL limit), every org asked exactly once.
        const asked = preReads().flatMap((c) => c.preds.find((p) => p.op === 'in')!.val as string[]);
        expect(asked.sort()).toEqual([...orgs].sort());
        for (const c of preReads()) expect((c.preds.find((p) => p.op === 'in')!.val as string[]).length).toBeLessThanOrEqual(100);
    });
});

describe('only the orgs the pre-read names are read and recomputed', () => {
    it('OTHER holds a stale subject, ORG none: OTHER is read (its page, then the empty page), ORG is not, the subject recomputed', async () => {
        seed([ORG, OTHER], [subject(subjectId(1), 'Target', { organization_id: OTHER, stale_at: at(NOW - 60_000) })]);
        const out = await runIntelTick(NOW);
        expect(out.recomputed).toBe(1);
        expect(h.db.rows('intel_subjects')[0].stale_at).toBeNull();
        expect(preReads()).toHaveLength(1);
        expect(orgReads().map(orgOf)).toEqual([OTHER, OTHER]);
    });

    it('a row the pre-read answers for an org outside the chunk adds nothing (rows are matched back to the chunk in code)', async () => {
        seed([ORG], [subject(subjectId(1), 'Target', { organization_id: OTHER, stale_at: at(NOW - 60_000) })]);
        const named = await orgsWithStaleSubjects([ORG]);
        expect(named).toEqual(new Set());
    });
});

describe('a pre-read that failed or came back full walks the whole chunk, as before', () => {
    it('failed: every org of the chunk is read, and the stale subject is recomputed (never "nothing stale")', async () => {
        seed([ORG, OTHER], [subject(subjectId(1), 'Target', { organization_id: OTHER, stale_at: at(NOW - 60_000) })]);
        h.db.failNext.push({ table: 'intel_subjects', verb: 'select', error: { code: '57014', message: 'canceling statement due to statement timeout' } });
        const out = await runIntelTick(NOW);
        expect(out.recomputed).toBe(1);
        expect(new Set(orgReads().map(orgOf))).toEqual(new Set([ORG, OTHER]));
        h.db.failNext.push({ table: 'intel_subjects', verb: 'select', error: { code: '57014', message: 'canceling statement due to statement timeout' } });
        expect(await orgsWithStaleSubjects([ORG, OTHER])).toBeNull();
    });

    it(`full (${INTEL_STALE_PAGE} rows, all one org's): the org the page left out is still read and recomputed`, async () => {
        const many = Array.from({ length: INTEL_STALE_PAGE }, (_, i) => subject(subjectId(i + 1), `T${i}`, { organization_id: ORG, stale_at: at(NOW - 60_000) }));
        const late = subject(subjectId(INTEL_STALE_PAGE + 1), 'Late', { organization_id: OTHER, stale_at: at(NOW - 60_000) });
        seed([ORG, OTHER], [...many, late]);
        expect(await orgsWithStaleSubjects([ORG, OTHER])).toBeNull();
        h.db.calls = [];
        const out = await runIntelTick(NOW);
        expect(out.recomputed).toBe(INTEL_STALE_PAGE + 1);
        expect(h.db.rows('intel_subjects').find((s) => s.id === late.id)!.stale_at).toBeNull();
        expect(orgReads().map(orgOf)).toContain(OTHER);
    }, 60_000);

    it('one short of full is trusted: the orgs it names, no others', async () => {
        const some = Array.from({ length: INTEL_STALE_PAGE - 1 }, (_, i) => subject(subjectId(i + 1), `T${i}`, { organization_id: ORG, stale_at: at(NOW - 60_000) }));
        seed([ORG, OTHER], some);
        expect(await orgsWithStaleSubjects([ORG, OTHER])).toEqual(new Set([ORG]));
    });
});

describe('the pre-read and the work it gates apply ONE predicate', () => {
    it('both reads carry STALE_SUBJECT, and nothing else but their org scope, keyset and page', async () => {
        seed([ORG], [subject(subjectId(1), 'Target', { stale_at: at(NOW - 60_000) })]);
        await runIntelTick(NOW);
        const strip = (c: Call) => c.preds.filter((p) => !(p.col === 'organization_id' && (p.op === 'in' || p.op === 'eq')) && !(p.col === 'id' && p.op === 'gt'));
        const [pre] = preReads();
        const [page] = orgReads();
        expect(strip(pre)).toEqual([{ op: 'isnot', col: STALE_SUBJECT.column, val: STALE_SUBJECT.value }]);
        expect(strip(page)).toEqual(strip(pre));
    });

    it('a subject is named by the pre-read exactly when its org\'s page read finds it', async () => {
        const variants: Row[] = [
            subject(subjectId(1), 'Stale', { stale_at: at(NOW - 60_000) }),
            subject(subjectId(2), 'Fresh', { stale_at: null }),
            subject(subjectId(3), 'Future', { organization_id: OTHER, stale_at: at(NOW + 60_000) }),
        ];
        for (const v of variants) {
            seed([ORG, OTHER], [v]);
            const named = await orgsWithStaleSubjects([ORG, OTHER]);
            seed([ORG, OTHER], [v]);
            await runIntelTick(NOW);
            const recomputed = h.db.rows('intel_standings').some((r) => r.subject_id === v.id);
            expect(named!.has(String(v.organization_id)), String(v.handle)).toBe(recomputed);
        }
    });
});
