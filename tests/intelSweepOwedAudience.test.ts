import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb, Row } from './fixtures/intelWriteDb';

// =============================================================================
// The nightly's owed work goes only to who acts on it AND clears it, and is signalled to the whole audience
// =============================================================================
// intel_advisory (a due review) is owed by the warrant:manage holders who read Intelligence and clear the advisory (its level
// and every caveat, or intel:manage), never for a partner's advisory; intel_bulletin (a bulletin that needs a window) by the
// intel:verify holders who clear it, never for an ally's copy (only its source may renew or end it). Each signal names
// INTEL_SIGNAL_AUDIENCE's whole permission audience, and an item settled before its rows landed is closed at once.
//
// The world (tests/fixtures/intelWorld.ts): HIGH (13) level 3, holds caveat 7, intel:verify + warrant:manage; MANAGE (14)
// intel:manage (the bypass); ADMIN (15) level 0, warrant:manage; LOW (12) level 1, intel:verify. FILER (11) acts on neither.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>>, resolves: [] as Array<Record<string, unknown>>, afterNotify: null as null | (() => void), noCreate: [] as number[], pastCap: null as null | { permission: string; ids: number[] } }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); h.afterNotify?.(); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; }),
}));
vi.mock('../lib/db/permissionHolders', () => {
    const holders = (permission: string): number[] => (permission === 'intel:manage' ? [14] : permission === 'intel:verify' ? [12, 13, 14] : permission === 'warrant:manage' ? [13, 14, 15]
        : permission === 'intel:create' ? [11, 12, 13, 14, 15].filter((id) => !h.noCreate.includes(id)) : [11, 12, 13, 14, 15]);
    return {
        // The org-wide list is capped (HOLDER_CAP_MAX, by id): `h.pastCap` names holders of one permission it cut, saturated.
        usersHoldingPermission: vi.fn(async (_org: string, permission: string) => {
            const cut = h.pastCap?.permission === permission ? h.pastCap.ids : [];
            return { ids: holders(permission).filter((id) => !cut.includes(id)), saturated: cut.length > 0 };
        }),
        userHoldsPermission: vi.fn(async (_org: string, id: number, permission: string) => holders(permission).includes(id)),
    };
});

const { runIntelNightly } = await import('../lib/db/sweeps/intel');
const { amendAdvisory } = await import('../lib/db/intelAdvisories');
const { ORG, HIGH, actor, seedWorld, subject, advisory } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const A1 = '00000000-0000-4000-8000-000000000401';
const A2 = '00000000-0000-4000-8000-000000000402';
const B1 = '00000000-0000-4000-8000-000000000501';
const B2 = '00000000-0000-4000-8000-000000000502';
const B3 = '00000000-0000-4000-8000-000000000503';
const FEED = 'f0000000-0000-4000-8000-000000000001';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const bulletin = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: 'Pirates', body: 'b', threat_level: 'hostile', location: null, created_by_id: 13, classification_level: 0,
    duration_minutes: 60, expires_at: at(NOW + HOUR), created_at: at(NOW - HOUR), filed_at: null, renewals: 0, renewals_unsighted: 0,
    last_renewed_at: null, indefinite_flagged_at: null, subject_id: null, source_organization_id: null, source_organization_name: null, source_feed_id: null, ...over,
});
const owed = (source: string) => h.notices.filter((n) => n.source === source);
const usersOf = (n: Record<string, unknown>) => [...((n.to as { users: number[] }).users)].sort((a, b) => a - b);

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    h.afterNotify = null;
    h.noCreate = [];
    h.pastCap = null;
    seedWorld(h.db, {
        organizations: [{ id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free' }],
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_subjects: [subject(S1, 'Target')],
    });
});

describe('a due review: owed by warrant:manage holders who read Intelligence and clear it', () => {
    it('a caveated advisory reaches only HIGH (holds the caveat) and MANAGE (the bypass); ADMIN is not told it exists', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        h.db.tables.warrant_limiting_markers = [{ warrant_id: A1, marker_id: 7, organization_id: ORG }];
        await runIntelNightly(NOW);
        expect(owed('intel_advisory')).toHaveLength(1);
        const n = owed('intel_advisory')[0];
        expect(usersOf(n)).toEqual([13, 14]);
        expect(n).toMatchObject({ kind: 'action', category: 'work', push: false, signal: 'audience', signalAudience: { permission: 'warrant:manage' }, link: `?view=intel&subject=${S1}` });
        expect(JSON.stringify([n.title, n.body])).not.toMatch(/Target|medevac/i);
    });

    // Review fix: intel:view is a Member default, so its org-wide holder list is capped at 2,000 by id; a warrant:manage
    // holder past the cut still reads Intelligence and is still owed the review (each cleared holder is asked).
    it('a holder past the capped org-wide intel:view list is still owed the review', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        h.db.tables.warrant_limiting_markers = [{ warrant_id: A1, marker_id: 7, organization_id: ORG }];
        h.pastCap = { permission: 'intel:view', ids: [13] };
        await runIntelNightly(NOW);
        expect(owed('intel_advisory')).toHaveLength(1);
        expect(usersOf(owed('intel_advisory')[0])).toEqual([13, 14]);
    });

    it("a partner's advisory, a closed one and one not yet due are never owed", async () => {
        h.db.tables.warrants = [
            advisory(A1, S1, { review_due_at: at(NOW - HOUR), source_feed_id: FEED }),
            advisory(A2, S1, { review_due_at: at(NOW - HOUR), closed_at: at(NOW - DAY), closed_reason: 'Done.', status: 'Cancelled' }),
            advisory('00000000-0000-4000-8000-000000000403', S1, { review_due_at: at(NOW + DAY) }),
        ];
        await runIntelNightly(NOW);
        expect(owed('intel_advisory')).toEqual([]);
        expect(h.db.rows('warrants').every((w) => w.review_flagged_at === null)).toBe(true);
    });

    it('one kept while its rows were being written is closed at once, signalled to the same audience', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        h.afterNotify = () => { Object.assign(h.db.rows('warrants')[0], { review_flagged_at: null, review_due_at: at(NOW + 30 * DAY) }); };
        await runIntelNightly(NOW);
        expect(h.resolves).toEqual([expect.objectContaining({
            source: 'intel_advisory', sourceId: A1, resolvedBy: { by: 'system', reason: 'settled' }, signal: 'audience', signalAudience: { permission: 'warrant:manage' },
        })]);
    });

    // An amend that closed the owed review used to leave the flag set and the date past, so the nightly (which takes
    // only unflagged advisories) never raised that advisory's review again.
    it('an amend while the review is owed is the review: the next date is set, the flag cleared, and it comes up again', async () => {
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: at(NOW - HOUR) })];
        await runIntelNightly(NOW);
        expect(owed('intel_advisory')).toHaveLength(1);

        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, instruction: 'Hail first.' });
        const after = h.db.rows('warrants')[0];
        expect(after.review_flagged_at).toBeNull();
        expect(Date.parse(String(after.review_due_at))).toBeGreaterThan(Date.now() + 29 * DAY);
        expect(h.resolves.filter((r) => r.source === 'intel_advisory' && r.sourceId === A1)).toHaveLength(1);

        h.notices = [];
        await runIntelNightly(Date.parse(String(after.review_due_at)) + HOUR);
        expect(owed('intel_advisory').map((n) => n.sourceId)).toEqual([A1]);
    });

    it('an amend while no review is due leaves the date alone and closes nothing', async () => {
        const due = at(NOW + 10 * DAY);
        h.db.tables.warrants = [advisory(A1, S1, { review_due_at: due })];
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, instruction: 'Hail first.' });
        expect(h.db.rows('warrants')[0]).toMatchObject({ review_due_at: due, review_flagged_at: null });
        expect(h.resolves).toEqual([]);
    });
});

describe('a bulletin that needs a window: owed by the verifiers who clear it', () => {
    it('legacy indefinite or set past 7 days and never renewed: owed; renewed, running within a week, or an ally\'s copy: not', async () => {
        h.db.tables.intel_bulletins = [
            bulletin(B1, { duration_minutes: 0, expires_at: '9999-12-31T23:59:59.000Z', classification_level: 2 }),
            bulletin(B2, { duration_minutes: 1440, created_at: at(NOW - 9 * DAY), expires_at: at(NOW + DAY), created_by_id: null, source_feed_id: FEED, source_organization_name: 'Kessler Salvage' }),
            bulletin(B3, { duration_minutes: 0, expires_at: '9999-12-31T23:59:59.000Z', source_organization_id: '00000000-0000-4000-8000-00000000bbbb', created_by_id: null }),
            bulletin('00000000-0000-4000-8000-000000000504', { created_at: at(NOW - 9 * DAY), expires_at: at(NOW + DAY), renewals: 2, last_renewed_at: at(NOW - HOUR) }),
            bulletin('00000000-0000-4000-8000-000000000505'),
        ];
        await runIntelNightly(NOW);
        const rows = owed('intel_bulletin');
        expect(rows.map((n) => n.sourceId).sort()).toEqual([B1, B2]);
        // A feed's import is not ours to renew.
        expect(Object.fromEntries(rows.map((n) => [n.sourceId, /renew/i.test(String(n.body))]))).toEqual({ [B1]: true, [B2]: false });
        // LOW (level 1) is not told it exists; HIGH (3) and MANAGE (the bypass) are.
        expect(usersOf(rows.find((n) => n.sourceId === B1) as Record<string, unknown>)).toEqual([13, 14]);
        expect(usersOf(rows.find((n) => n.sourceId === B2) as Record<string, unknown>)).toEqual([12, 13, 14]);
        for (const n of rows) expect(n).toMatchObject({ kind: 'action', category: 'work', push: false, signal: 'audience', signalAudience: { permission: 'intel:view' } });
        expect(h.db.rows('intel_bulletins').find((b) => b.id === B3)?.indefinite_flagged_at).toBeNull();
    });

    // Renew and end sit on intel:create at the dispatcher, so the row goes only to who can press them.
    it('a verifier or a Manage-only role without intel:create is not owed the row: it cannot renew or end the bulletin', async () => {
        h.db.tables.intel_bulletins = [bulletin(B2, { duration_minutes: 1440, created_at: at(NOW - 9 * DAY), expires_at: at(NOW + DAY) })];
        h.noCreate = [12, 14];
        await runIntelNightly(NOW);
        const rows = owed('intel_bulletin');
        expect(rows).toHaveLength(1);
        expect(usersOf(rows[0])).toEqual([13]);
        expect(rows[0]).toMatchObject({ signalAudience: { permission: 'intel:view' } });
    });

    // Review fix: intel:create is a Member default, so its org-wide holder list is capped at 2,000 by id; a verifier past the
    // cut still holds it and is still owed the row (each cleared verifier is asked, never the capped list).
    it('a verifier past the capped org-wide intel:create list is still owed the row', async () => {
        h.db.tables.intel_bulletins = [bulletin(B2, { duration_minutes: 1440, created_at: at(NOW - 9 * DAY), expires_at: at(NOW + DAY) })];
        h.pastCap = { permission: 'intel:create', ids: [13] };
        await runIntelNightly(NOW);
        const rows = owed('intel_bulletin');
        expect(rows).toHaveLength(1);
        expect(usersOf(rows[0])).toEqual([12, 13, 14]);
    });

    it('nobody who clears it holds intel:create: no row at all', async () => {
        h.db.tables.intel_bulletins = [bulletin(B2, { duration_minutes: 1440, created_at: at(NOW - 9 * DAY), expires_at: at(NOW + DAY) })];
        h.noCreate = [12, 13, 14];
        await runIntelNightly(NOW);
        expect(owed('intel_bulletin')).toEqual([]);
    });

    // The Bulletins page hides a blocked source's bulletins (bulletinsBlockedTree), so owed work on one could never be done
    // or deleted. Neither the feed's own import nor a label-only import of it is flagged.
    const blockFeed = () => {
        h.db.tables.trusted_intel_feeds = [{ id: FEED, organization_id: ORG, label: 'Crimson Vanguard', partner_organization_id: null }];
        h.db.tables.intel_source_tiers = [{ id: 1, organization_id: ORG, feed_id: FEED, partner_organization_id: null, tier: 'blocked' }];
        const pinned = { duration_minutes: 0, expires_at: '9999-12-31T23:59:59.000Z', created_by_id: null };
        h.db.tables.intel_bulletins = [
            bulletin(B1, { ...pinned, source_feed_id: FEED, source_organization_name: 'Crimson Vanguard' }),
            bulletin(B2, { ...pinned, source_organization_name: 'Crimson Vanguard' }),
            bulletin(B3, { ...pinned, source_organization_name: 'Another Feed' }),
        ];
    };

    it("a blocked source's legacy bulletin, by its feed or by its label alone, is never owed; another feed's is", async () => {
        blockFeed();
        await runIntelNightly(NOW);
        expect(owed('intel_bulletin').map((n) => n.sourceId)).toEqual([B3]);
        expect(h.db.rows('intel_bulletins').filter((b) => b.indefinite_flagged_at !== null).map((b) => b.id)).toEqual([B3]);
    });

    it('blocked sources that cannot be read flag nothing in that org (fail closed)', async () => {
        blockFeed();
        h.db.failNext.push({ table: 'intel_source_tiers', verb: 'select', error: { code: 'XX000', message: 'connection reset' } });
        await runIntelNightly(NOW);
        expect(owed('intel_bulletin')).toEqual([]);
        expect(h.db.rows('intel_bulletins').every((b) => b.indefinite_flagged_at === null)).toBe(true);
    });
});
