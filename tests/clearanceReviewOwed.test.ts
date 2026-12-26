import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// The 11-month clearance review: people_ops_daily raises it ONCE, claim-first
// =============================================================================
// The spine's notify writes its action rows into the fake (so "still open" and "raised since" are real reads) and resolve
// is captured; the fail-closed claim (lib/cronLock.ts withCronClaim) is driven by the test. Pinned.
//   - The member left out; the whole audience on the signal), one count line per org.
//   - raised once: a second run while it is open, and a run after it was answered with no renewal, raise nothing; a
//     renewal (a new stamp) starts the next year;
//   - nothing for a level 3 clearance, a departed or deleted member, or a suspended org;
//   - People Ops off: the review goes to admin:user:manage_clearance instead, the same once.
//   - the claim fails CLOSED: another holder or an unreadable lease layer raises nothing (the next tick does);
//   - every resolve path's notices module call: the review and the owed grant by member (the writers that call it are
//     pinned in clearanceGrantFilesCase, departureRecord, partWaysOwesDeparture and orgBanActions).

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    claim: 'ran' as 'ran' | 'held' | 'unavailable',
    claims: [] as string[],
    /** The desks' holders the owed-work routing reads (lib/db/owedRouting.ts). */
    holders: {} as Record<string, number[]>,
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => ({ ids: [...(h.holders[permission] ?? [])], saturated: false })),
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => (k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k]),
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => {
        h.notices.push(input);
        h.db.tables.notifications.push({
            id: 1000 + h.notices.length, organization_id: input.organizationId, user_id: 77, kind: input.kind, source: input.source,
            source_id: input.sourceId, resolved_at: null, created_at: new Date().toISOString(),
        });
        return { recipientIds: [77], notificationIds: [1000 + h.notices.length] };
    }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 0; }),
}));
vi.mock('../lib/cronLock.js', () => ({
    withCronClaim: vi.fn(async (name: string, _hold: number, fn: () => Promise<void>) => {
        h.claims.push(name);
        if (h.claim === 'ran') await fn();
        return h.claim;
    }),
}));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import { runPeopleOpsDaily, CLEARANCE_REVIEW_CLAIM } from '../lib/db/sweeps/peopleOps';
import {
    CLEARANCE_GRANT_SOURCE, CLEARANCE_REVIEW_SOURCE, CLEARANCE_REVIEW_WORDS, resolveClearanceOwedWork, resolveClearanceReview,
} from '../lib/db/clearanceNotices';
import { resetClearanceFloors } from '../lib/db/clearanceLapse';
import { OWED_ROUTE_WORDS } from '../lib/db/owedRouting';

const ORG = '00000000-0000-4000-8000-0000000000e1';
const OFF = '00000000-0000-4000-8000-0000000000e2';
const SUSP = '00000000-0000-4000-8000-0000000000e3';
const FLOOR = '2027-01-10T09:00:00.000Z';
const NOW = Date.parse('2027-12-15T00:25:00.000Z'); // 11 months after FLOOR and after a 2027-01-01 stamp; before 2027-02-01's
const org = (id: string, over: Row = {}): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free', ...over,
});
const rung = (id: number, o: string, level: number): Row => ({ id, organization_id: o, level, name: `L${level}`, description: null });
const holder = (id: number, o: string, levelId: number, reviewedAt: string | null, over: Row = {}): Row => ({
    id, organization_id: o, clearance_level_id: levelId, clearance_reviewed_at: reviewedAt, deleted_at: null, departed_at: null, ...over,
});
const M = { due: 10, legacy: 11, notYet: 12, low: 13, departed: 14, deleted: 15, off: 16, susp: 17 } as const;
/** Two People Ops managers: one free of every member here, one who leads M.due's unit (recused from a vetting for them). */
const MGR = { free: 70, lead: 71 } as const;

beforeEach(() => {
    resetClearanceFloors();
    h.notices.length = 0;
    h.resolves.length = 0;
    h.claims.length = 0;
    h.claim = 'ran';
    h.holders = { 'hr:manager': [MGR.free, MGR.lead] };
    h.db = makeFakeDb({
        roles: [{ id: 1, organization_id: ORG, name: 'Client', is_system: true }, { id: 2, organization_id: ORG, name: 'Member', is_system: true }],
        units: [{ id: 9, organization_id: ORG, parent_unit_id: null, leader_id: MGR.lead }],
        settings: [],
        organizations: [org(ORG), org(OFF, { features: { hr: { enabled: false } } }), org(SUSP, { suspended_at: '2027-11-01T00:00:00.000Z' })],
        pricing_tiers: [{ tier_name: 'free', max_members: 20, is_active: true }],
        security_clearances: [rung(1, ORG, 3), rung(2, ORG, 5), rung(3, OFF, 5), rung(4, SUSP, 5)],
        release_notices: [{ id: 1, organization_id: ORG, version: '16.0', module: 'roles', key: 'x', created_at: FLOOR }],
        users: [
            holder(M.due, ORG, 2, '2027-01-01T00:00:00.000Z', { unit_id: 9 }),
            holder(M.legacy, ORG, 2, null),
            holder(M.notYet, ORG, 2, '2027-02-01T00:00:00.000Z'),
            holder(M.low, ORG, 1, '2020-01-01T00:00:00.000Z'),
            holder(M.departed, ORG, 2, '2026-01-01T00:00:00.000Z', { departed_at: '2027-06-01T00:00:00.000Z' }),
            holder(M.deleted, ORG, 2, '2026-01-01T00:00:00.000Z', { deleted_at: '2027-06-01T00:00:00.000Z' }),
            holder(M.off, OFF, 3, '2026-01-01T00:00:00.000Z'),
            holder(M.susp, SUSP, 4, '2026-01-01T00:00:00.000Z'),
            { ...holder(MGR.free, ORG, 1, null), role_id: 2, unit_id: null },
            { ...holder(MGR.lead, ORG, 1, null), role_id: 2, unit_id: 9 },
        ],
        notifications: [],
        hr_applications: [], hr_application_logs: [], organization_bans: [], sanction_actions: [], sweep_actions: [],
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

const reviews = () => h.notices.filter((n) => n.source === CLEARANCE_REVIEW_SOURCE);
/** The reviews of the org with People Ops on (the OFF org's member has their own, to the clearance writers). */
const hrReviews = () => reviews().filter((n) => n.organizationId === ORG);

describe('people_ops_daily raises the 11-month clearance review', () => {
    it('owes one review per due member to hr:manager, bell only, the member left out, the whole audience signalled', async () => {
        const r = await runPeopleOpsDaily(NOW);
        expect(r.failed).toBe(false);
        expect(hrReviews().map((n) => n.sourceId).sort()).toEqual([String(M.due), String(M.legacy)]);
        expect(hrReviews()[0]).toMatchObject({
            organizationId: ORG, kind: 'action', category: 'work', type: CLEARANCE_REVIEW_SOURCE,
            title: CLEARANCE_REVIEW_WORDS.title, body: CLEARANCE_REVIEW_WORDS.body, push: false,
            signal: 'audience', signalAudience: { permission: 'hr:manager' },
        });
        // Owed to the managers a vetting for the member would not refuse. M.due's unit lead is not one.
        expect(reviews().find((n) => n.sourceId === String(M.due))?.to).toEqual({ users: [MGR.free] });
        expect(reviews().find((n) => n.sourceId === String(M.legacy))?.to).toEqual({ users: [MGR.free, MGR.lead] });
        expect(r.reviews).toBe(3);
        expect(h.db.tables.sweep_actions).toEqual([
            expect.objectContaining({ organization_id: ORG, job: 'people_ops_daily', subject: 'clearance_review', outcome: 'told', count: 2, record_id: null }),
            expect.objectContaining({ organization_id: OFF, job: 'people_ops_daily', subject: 'clearance_review', outcome: 'told', count: 1, record_id: null }),
        ]);
        expect(h.claims).toEqual([CLEARANCE_REVIEW_CLAIM]);
        // It never lowers a clearance: nothing on users is written.
        expect(h.db.writes('users')).toHaveLength(0);
    });
    it('raised ONCE: a second run while it is open, and a run after it was answered with no renewal, raise nothing', async () => {
        await runPeopleOpsDaily(NOW);
        await runPeopleOpsDaily(NOW + 86_400_000);
        expect(reviews()).toHaveLength(3);
        for (const n of h.db.tables.notifications) n.resolved_at = new Date(NOW + 2 * 86_400_000).toISOString();
        await runPeopleOpsDaily(NOW + 3 * 86_400_000);
        expect(reviews()).toHaveLength(3);
    });
    it('a renewal (a new stamp) starts the next year: not due again until 11 months after it', async () => {
        await runPeopleOpsDaily(NOW);
        for (const n of h.db.tables.notifications) n.resolved_at = new Date(NOW).toISOString();
        const due = h.db.tables.users.find((u) => u.id === M.due) as Row;
        due.clearance_reviewed_at = new Date(NOW + 86_400_000).toISOString();
        await runPeopleOpsDaily(NOW + 2 * 86_400_000);
        expect(hrReviews()).toHaveLength(2);
        const later = Date.parse('2028-11-20T00:25:00.000Z');
        vi.setSystemTime(later);
        await runPeopleOpsDaily(later);
        expect(reviews().filter((n) => n.sourceId === String(M.due))).toHaveLength(2);
    });
    it('the deploy floor: a v15 grant is not due before 11 months after the org\'s release instant', async () => {
        const before = Date.parse('2027-12-10T08:00:00.000Z');
        vi.setSystemTime(before);
        await runPeopleOpsDaily(before);
        expect(hrReviews().map((n) => n.sourceId)).toEqual([String(M.due)]);
    });
    it('nothing for level 3, a departed or deleted member, or a suspended org', async () => {
        await runPeopleOpsDaily(NOW);
        const raised = reviews().map((n) => n.sourceId);
        for (const id of [M.low, M.departed, M.deleted, M.susp, M.notYet]) expect(raised).not.toContain(String(id));
    });
    it('People Ops off, the review goes to the members who can set clearances, signalled to them, once', async () => {
        await runPeopleOpsDaily(NOW);
        const off = reviews().filter((n) => n.organizationId === OFF);
        expect(off).toEqual([expect.objectContaining({
            sourceId: String(M.off), to: { permission: 'admin:user:manage_clearance' }, kind: 'action', category: 'work', type: CLEARANCE_REVIEW_SOURCE,
            title: CLEARANCE_REVIEW_WORDS.title, body: CLEARANCE_REVIEW_WORDS.body, push: false, excludeUserIds: [M.off],
            signal: 'audience', signalAudience: { permission: 'admin:user:manage_clearance' },
        })]);
        // People Ops on: never to the writers.
        // People Ops on: its managers, by id (the routing's now).
        for (const n of hrReviews()) expect(n.to).toHaveProperty('users');
        await runPeopleOpsDaily(NOW + 86_400_000);
        expect(reviews().filter((n) => n.organizationId === OFF)).toHaveLength(1);
    });
    it('nothing at all in release\'s first year (no read of the holders)', async () => {
        const early = Date.parse('2027-06-01T00:25:00.000Z');
        vi.setSystemTime(early);
        await runPeopleOpsDaily(early);
        expect(reviews()).toHaveLength(0);
        expect(h.claims).toEqual([]);
        expect(h.db.reads('security_clearances')).toHaveLength(0);
    });
    it('the claim fails CLOSED: another holder raises nothing; an unreadable lease layer raises nothing and reports a failure', async () => {
        h.claim = 'held';
        expect((await runPeopleOpsDaily(NOW)).failed).toBe(false);
        expect(reviews()).toHaveLength(0);
        h.claim = 'unavailable';
        expect((await runPeopleOpsDaily(NOW)).failed).toBe(true);
        expect(reviews()).toHaveLength(0);
    });
    it('a holders read that fails raises nothing and reports a failure', async () => {
        h.db.fail = (c) => (c.table === 'users' ? { code: '57014', message: 'timeout' } : null);
        expect((await runPeopleOpsDaily(NOW)).failed).toBe(true);
        expect(reviews()).toHaveLength(0);
    });
});

describe('the resolve calls (server-internal)', () => {
    it('the review alone, by member, signalling both audiences it may have been raised to', async () => {
        await resolveClearanceReview(ORG, M.due, { by: 'user', userId: 5 });
        expect(h.resolves).toEqual([
            expect.objectContaining({
                organizationId: ORG, source: CLEARANCE_REVIEW_SOURCE, sourceId: String(M.due), scope: 'group', signal: 'audience', signalAudience: { permission: 'hr:manager' },
            }),
            expect.objectContaining({
                organizationId: ORG, source: CLEARANCE_REVIEW_SOURCE, sourceId: String(M.due), scope: 'group', signal: 'audience', signalAudience: { permission: 'admin:user:manage_clearance' },
            }),
        ]);
    });
    it('both owed kinds of a member (the clearance changed; the member left, was deleted or banned for good)', async () => {
        await resolveClearanceOwedWork(ORG, M.due, { by: 'system', reason: 'member_left' });
        expect(h.resolves.map((r) => [r.source, r.sourceId, (r.signalAudience as { permission: string }).permission])).toEqual([
            [CLEARANCE_REVIEW_SOURCE, String(M.due), 'hr:manager'],
            [CLEARANCE_GRANT_SOURCE, String(M.due), 'admin:user:manage_clearance'],
        ]);
    });
});

describe('a clearance review nobody free of the member can work', () => {
    it('goes to the whole desk, the member left out, and says nobody can act on it yet', async () => {
        h.holders = { 'hr:manager': [MGR.lead] };
        (h.db.tables.users.find((u) => u.id === M.legacy) as Row).unit_id = 9;
        (h.db.tables.users.find((u) => u.id === M.due) as Row).unit_id = 9;
        const r = await runPeopleOpsDaily(NOW);
        expect(r.failed).toBe(false);
        for (const n of hrReviews()) {
            expect(n).toMatchObject({ to: { permission: 'hr:manager' }, body: OWED_ROUTE_WORDS.nobody, excludeUserIds: [Number(n.sourceId)] });
        }
        expect(hrReviews()).toHaveLength(2);
    });
});
