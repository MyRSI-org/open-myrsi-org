import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The personnel_away sweep: "away ends tomorrow", once
// =============================================================================
// The notice is claimed on notified_at, and only the run whose UPDATE flipped the row tells anyone. Pinned.
//   - a member whose running spell ends tomorrow is told exactly once (two replicas at once, then a third tick): fyi,
//     about_me, bell only, generic words and a link to their own record, no date;
//   - a spell that has not started, or ends later, is not told; a Client's or a departed member's is claimed and told
//     to nobody; a suspended org's is not claimed at all (it waits);
//   - a spell past its last day is closed (ended_at, ended_by NULL), once;
//   - The org listing failing claims nothing.
import type { Row, Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));

import { systemRoles } from './fixtures/personnelStore';
import { cache } from '../lib/cache';
import { deliverPush } from '../lib/pushTransport.js';
import { runPersonnelAway, AWAY_ENDS_WORDS, AWAY_NOTICE_TYPE } from '../lib/db/sweeps/personnel';
import { CRON_JOBS } from '../lib/cronJobs';
import { catchUpHeldJobs, withCronLease } from '../lib/cronLock';

const ORG = '11111111-1111-4111-8111-111111111111';
const SUSPENDED = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-10-16T00:15:00.000Z');
const TOMORROW = '2026-10-17';
const ME = 21, LATER = 22, AHEAD = 23, CLIENT = 24, GONE = 25, LAPSED = 26, THEIRS = 91;

const member = (id: number, extra: Row = {}): Row => ({ id, organization_id: ORG, role_id: 2, deleted_at: null, name: `Member ${id}`, ...extra });
const spell = (id: string, org: string, userId: number, startsOn: string, endsOn: string): Row =>
    ({ id, organization_id: org, user_id: userId, starts_on: startsOn, ends_on: endsOn, created_by: userId, ended_at: null, ended_by: null, notified_at: null });

beforeEach(() => {
    cache.clear();
    vi.mocked(deliverPush).mockClear();
    h.store.reset({
        organizations: [
            { id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 6, over_cap_grace_until: null, pricing_tier: 'free' },
            { id: SUSPENDED, features: {}, suspended_at: '2026-10-01T00:00:00Z', subscription_status: 'active', member_count: 1, over_cap_grace_until: null, pricing_tier: 'free' },
        ],
        pricing_tiers: [{ tier_name: 'free', max_members: 100, is_active: true }],
        roles: [...systemRoles(ORG, 1), ...systemRoles(SUSPENDED, 11)],
        users: [
            member(ME), member(LATER), member(AHEAD), member(CLIENT, { role_id: 1 }), member(GONE, { deleted_at: '2026-10-10T00:00:00Z' }), member(LAPSED),
            { id: THEIRS, organization_id: SUSPENDED, role_id: 12, deleted_at: null, name: 'Elsewhere' },
        ],
        member_absences: [
            spell('s-me', ORG, ME, '2026-10-10', TOMORROW),
            spell('s-later', ORG, LATER, '2026-10-10', '2026-10-20'),
            spell('s-ahead', ORG, AHEAD, TOMORROW, TOMORROW),
            spell('s-client', ORG, CLIENT, '2026-10-10', TOMORROW),
            spell('s-gone', ORG, GONE, '2026-10-10', TOMORROW),
            spell('s-lapsed', ORG, LAPSED, '2026-10-01', '2026-10-14'),
            spell('s-theirs', SUSPENDED, THEIRS, '2026-10-10', TOMORROW),
        ],
        notifications: [],
        sweep_actions: [],
    });
});

const row = (id: string) => (h.store.rows.member_absences ?? []).find((r) => r.id === id);
const notices = () => h.store.rows.notifications ?? [];

describe('personnel_away: away ends tomorrow, told once (claim-first)', () => {
    it('is a daily CRON_JOBS row', () => {
        expect(CRON_JOBS.personnel_away).toMatchObject({ schedule: '15 0 * * *', intervalSeconds: 86_400 });
    });

    it('two replicas in one tick tell the member exactly once; a third tick tells nobody', async () => {
        const [a, b] = await Promise.all([runPersonnelAway(NOW), runPersonnelAway(NOW)]);
        expect(a.told + b.told).toBe(1);
        expect(notices()).toHaveLength(1);
        expect(notices()[0]).toMatchObject({
            organization_id: ORG, user_id: ME, kind: 'fyi', category: 'about_me', type: AWAY_NOTICE_TYPE,
            title: AWAY_ENDS_WORDS.title, body: AWAY_ENDS_WORDS.body, link: 'member-record',
        });
        expect(JSON.stringify(notices()[0])).not.toContain('2026-10');
        expect(deliverPush).not.toHaveBeenCalled();
        const third = await runPersonnelAway(NOW);
        expect(third.told).toBe(0);
        expect(notices()).toHaveLength(1);
    });

    it('a spell that ends later, or has not started, is not claimed; a Client\'s and a departed member\'s are claimed and told to nobody', async () => {
        const r = await runPersonnelAway(NOW);
        expect(row('s-later')?.notified_at ?? null).toBeNull();
        expect(row('s-ahead')?.notified_at ?? null).toBeNull();
        expect(row('s-client')?.notified_at).toEqual(expect.any(String));
        expect(row('s-gone')?.notified_at).toEqual(expect.any(String));
        expect(r.claimedSilently).toBe(2);
        expect(notices().map((n) => n.user_id)).toEqual([ME]);
    });

    it("a suspended org's spell is not claimed: it waits for a tick that may tell it", async () => {
        await runPersonnelAway(NOW);
        expect(row('s-theirs')?.notified_at ?? null).toBeNull();
        expect(notices().some((n) => n.organization_id === SUSPENDED)).toBe(false);
    });

    it('a spell past its last day is closed by nobody (ended_by NULL), once', async () => {
        const first = await runPersonnelAway(NOW);
        expect(first.closed).toBe(1);
        expect(row('s-lapsed')).toMatchObject({ ended_by: null, ended_at: new Date(NOW).toISOString() });
        expect((await runPersonnelAway(NOW)).closed).toBe(0);
        expect(row('s-me')?.ended_at ?? null).toBeNull();
    });

    it('the org listing failing claims nothing and says so', async () => {
        h.store.fail((c) => (c.table === 'organizations' ? { code: 'XX000', message: 'down' } : null));
        const r = await runPersonnelAway(NOW);
        expect(r.failed).toBe(true);
        expect(r.told).toBe(0);
        expect(row('s-me')?.notified_at ?? null).toBeNull();
        expect(notices()).toEqual([]);
    });

    it('the holds one count line per org and outcome, never a member', async () => {
        await runPersonnelAway(NOW);
        const log = (h.store.rows.sweep_actions ?? []).map((l) => [l.organization_id, l.job, l.subject, l.record_id, l.outcome, l.count]);
        expect(log).toEqual(expect.arrayContaining([
            [ORG, 'personnel_away', 'member_absences', null, 'lapsed', 1],
            [ORG, 'personnel_away', 'member_absences', null, 'told', 1],
        ]));
        expect(log).toHaveLength(2);
    });
});

describe('a run a maintenance close held', () => {
    it('the first minute after Open up makes it, the same day: "Your away ends tomorrow" still goes out, then the next run has nothing', async () => {
        h.store.rows.platform_settings = [{ key: 'maintenance_held_jobs', value: ['personnel_away'] }];
        const threeHoursLate = NOW + 3 * 3_600_000;
        const ran = await catchUpHeldJobs((name) => (name === 'personnel_away'
            ? () => withCronLease('personnel_away', CRON_JOBS.personnel_away.holdSeconds, async () => { await runPersonnelAway(threeHoursLate); })
            : undefined));
        expect(ran).toEqual(['personnel_away']);
        expect(row('s-me')?.notified_at).not.toBeNull();
        expect(notices().filter((n) => n.user_id === ME)).toHaveLength(1);
        expect(row('s-lapsed')?.ended_at).not.toBeNull();
        expect((await runPersonnelAway(threeHoursLate)).told).toBe(0);
    });
});
