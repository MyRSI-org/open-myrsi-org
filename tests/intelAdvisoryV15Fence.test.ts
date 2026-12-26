import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A classified advisory exists now, and every reader judges it
// =============================================================================
// The v15 readers (lib/db.ts getWarrantsState / getWarrantDetail: the boot bundle, `main`, the `warrants` and
// `warrant_detail` subsets) read neither an advisory's level nor its caveats, so a hold kept every advisory UNCLASSIFIED
// until the last reader that judged neither did.
//   - an advisory is issued and amended at a level and under caveats, within the actor's own (the write gate's rules,
//     tests/intelAdvisoryWriteGate.test.ts);
//   - the v15 readers stay retired;
//   - the nightly judges the review's audience on the level and caveats its CLAIM returned, never an earlier read's, so an
//     amend that raised either in between tells nobody who no longer clears it.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/db/permissionHolders', () => {
    const holders = (permission: string): number[] => (permission === 'intel:manage' ? [14] : permission === 'intel:verify' ? [12, 13, 14] : permission === 'warrant:manage' ? [13, 14, 15] : [11, 12, 13, 14, 15]);
    return {
        usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({ ids: holders(permission), saturated: false })),
        userHoldsPermission: vi.fn(async (_org: string, id: number, permission: string) => holders(permission).includes(id)),
    };
});

const { issueAdvisory, amendAdvisory } = await import('../lib/db/intelAdvisories');
const { runIntelNightly } = await import('../lib/db/sweeps/intel');
const barrel = await import('../lib/db');
const { ORG, HIGH, MANAGE, actor, seedWorld, subject, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const A1 = '00000000-0000-4000-8000-000000000401';
const NOW = Date.now();
const HOUR = 3_600_000;
const at = (ms: number) => new Date(ms).toISOString();
const caveatsOf = (id: string) => h.db.rows('warrant_limiting_markers').filter((m) => m.warrant_id === id).map((m) => m.marker_id);

beforeEach(() => {
    h.notices = [];
    seedWorld(h.db, {
        organizations: [{ id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free' }],
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_subjects: [subject(S1, 'Target')],
        warrants: [advisory(A1, S1)],
    });
});

describe('the hold is lifted: an advisory carries a level and caveats', () => {
    it('the v15 advisory readers stay retired: the barrel serves neither', () => {
        expect('getWarrantsState' in barrel).toBe(false);
        expect('getWarrantDetail' in barrel).toBe(false);
    });

    it('issued at a level and under a caveat the issuer holds, it is stored with both', async () => {
        const { id } = await issueAdvisory(ORG, actor(HIGH), { subjectId: S1, severity: 'high', reason: 'Fired on a medevac.', level: 2, markerIds: [7] });
        expect(h.db.rows('warrants').find((r) => r.id === id)).toMatchObject({ classification_level: 2 });
        expect(caveatsOf(id)).toEqual([7]);
    });

    // Security stage 3: the signal names no subject either (a subject is listed only to a reader who can see something about
    // it).
    it("a classified advisory's realtime signal is an id-less intel_update on the staff channel, nothing of the advisory or its subject", async () => {
        h.db.emits.length = 0;
        await issueAdvisory(ORG, actor(HIGH), { subjectId: S1, severity: 'high', reason: 'Fired on a medevac.', instruction: 'Break off.', level: 2, markerIds: [7] });
        expect(h.db.emits.length).toBeGreaterThan(0);
        for (const e of h.db.emits) {
            expect(e.channel.startsWith('db-staff-'), e.channel).toBe(true);
            expect(e).toMatchObject({ event: 'intel_update', payload: {} });
            expect(Object.keys(e.payload)).toEqual([]);
        }
    });

    it('amended to a level and a caveat, by intel:manage, both are written', async () => {
        await amendAdvisory(ORG, actor(MANAGE), { advisoryId: A1, level: 3, markerIds: [7] });
        expect(h.db.rows('warrants').find((r) => r.id === A1)).toMatchObject({ classification_level: 3 });
        expect(caveatsOf(A1)).toEqual([7]);
    });
});

describe("the nightly's review audience is the claim's level and caveats", () => {
    const owed = () => h.notices.filter((n) => n.source === 'intel_advisory');
    const usersOf = (n: Record<string, unknown>) => [...((n.to as { users: number[] }).users)].sort((a, b) => a - b);

    it('read unclassified, raised to level 3 before the claim: ADMIN (level 0) is not told', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        h.db.beforeWrite.push({ table: 'warrants', verb: 'update', run: () => { Object.assign(h.db.rows('warrants')[0], { classification_level: 3 }); } });
        await runIntelNightly(NOW);
        expect(owed()).toHaveLength(1);
        expect(usersOf(owed()[0])).toEqual([13, 14]);
    });

    it('read uncaveated, a caveat added before the claim: only who holds it (and intel:manage) is told', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        h.db.beforeWrite.push({ table: 'warrants', verb: 'update', run: () => { h.db.tables.warrant_limiting_markers = [{ warrant_id: A1, marker_id: 7, organization_id: ORG }]; } });
        await runIntelNightly(NOW);
        expect(usersOf(owed()[0])).toEqual([13, 14]);
    });

    it('unchanged, an unclassified one is owed by every warrant:manage holder who reads Intelligence', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        await runIntelNightly(NOW);
        expect(usersOf(owed()[0])).toEqual([13, 14, 15]);
    });
});
