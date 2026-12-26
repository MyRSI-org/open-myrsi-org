import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb, Row } from './fixtures/intelWriteDb';

// =============================================================================
// An ended bulletin is FILED, never deleted; and only eligible orgs are ticked
// =============================================================================
// v15's bulletin_cleanup hard-deleted every expired windowed bulletin in every org, every five minutes; Bulletins history
// went with it. intel_tick replaces it (the job is retired from CRON_JOBS): an ended bulletin gets filed_at and stays, a
// running or legacy-indefinite one is untouched, and an org with Intelligence off, suspended, or whose eligibility could not
// be read is not touched at all.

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
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(async () => ({ ids: [], saturated: false })) }));

const { runIntelTick } = await import('../lib/db/sweeps/intel');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { ORG, OTHER, seedWorld } = await import('./fixtures/intelWorld');

const SUSPENDED = '00000000-0000-4000-8000-00000000cccc';
const HOUR = 3_600_000;
const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const org = (id: string, over: Row = {}): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 5, over_cap_grace_until: null, pricing_tier: 'free', ...over,
});
let seq = 0;
const bulletin = (orgId: string, title: string, over: Row = {}): Row => ({
    id: `00000000-0000-4000-8000-0000000007${String(++seq).padStart(2, '0')}`, organization_id: orgId, title, body: 'b', threat_level: 'hostile',
    location: null, created_by_id: 13, classification_level: 0, duration_minutes: 60, expires_at: at(NOW - HOUR), created_at: at(NOW - 2 * HOUR),
    filed_at: null, renewals: 0, renewals_unsighted: 0, last_renewed_at: null, indefinite_flagged_at: null, subject_id: null,
    source_organization_id: null, source_organization_name: null, source_feed_id: null, ...over,
});
const byTitle = (title: string) => h.db.rows('intel_bulletins').find((b) => b.title === title) as Row;

beforeEach(() => {
    seq = 0;
    seedWorld(h.db, {
        organizations: [org(ORG), org(OTHER, { features: { intel: { enabled: false } } }), org(SUSPENDED, { suspended_at: at(NOW - HOUR) })],
        pricing_tiers: [{ tier_name: 'free', max_members: null, is_active: true }],
        intel_bulletins: [
            bulletin(ORG, 'Ended'),
            bulletin(ORG, 'Running', { expires_at: at(NOW + HOUR) }),
            bulletin(ORG, 'Legacy indefinite', { duration_minutes: 0, expires_at: '9999-12-31T23:59:59.000Z' }),
            bulletin(ORG, 'Already filed', { filed_at: at(NOW - 3 * HOUR), expires_at: at(NOW - 3 * HOUR) }),
            bulletin(OTHER, 'Ended, Intelligence off'),
            bulletin(SUSPENDED, 'Ended, org suspended'),
        ],
    });
});

describe('intel_tick files an ended bulletin and deletes nothing', () => {
    it('the ended one is filed and kept; nothing else moves; no delete is ever sent', async () => {
        const out = await runIntelTick(NOW);
        expect(out).toMatchObject({ orgs: 1, filed: 1, failed: false });
        expect(h.db.rows('intel_bulletins')).toHaveLength(6);
        expect(byTitle('Ended').filed_at).toBe(at(NOW));
        expect(byTitle('Running').filed_at).toBeNull();
        expect(byTitle('Legacy indefinite').filed_at).toBeNull();
        expect(byTitle('Already filed').filed_at).toBe(at(NOW - 3 * HOUR));
        expect(byTitle('Ended, Intelligence off').filed_at).toBeNull();
        expect(byTitle('Ended, org suspended').filed_at).toBeNull();
        expect(h.db.calls.filter((c) => c.verb === 'delete')).toEqual([]);
    });

    it('v15\'s bulletin_cleanup is retired: no job deletes bulletins on a schedule', () => {
        expect(Object.keys(CRON_JOBS)).not.toContain('bulletin_cleanup');
        expect(CRON_JOBS.intel_tick).toEqual({ schedule: '*/5 * * * *', intervalSeconds: 300, holdSeconds: 270, label: 'Intelligence tick' });
        expect(CRON_JOBS.intel_nightly.schedule).toBe('40 3 * * *');
    });

    it('an eligibility read that fails advances nothing', async () => {
        h.db.failNext.push({ table: 'organizations', verb: 'select', error: { code: '57014', message: 'timeout' } });
        const out = await runIntelTick(NOW);
        expect(out).toMatchObject({ failed: true, filed: 0 });
        expect(h.db.writes()).toEqual([]);
    });
});
