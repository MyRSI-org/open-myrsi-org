import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// A probation's end is owed to People Ops' managers (people_ops_daily, half 5)
// =============================================================================
// The spine's notify writes its action rows into the fake (so "still open" and "raised since" are real reads) and resolve
// is captured; the fail-closed claim is driven by the test. Pinned.
//   - a started track with no verdict past its end owes ONE "A probation needs a decision" to hr:manager (action, work,
//     bell; the member left out; the whole audience on the signal; the Onboarding page), one count line per org;
//   - raised once per end: a second run while open, and a run after it was answered with the end unmoved, raise nothing;
//     an Extend (resolved, the end moved) raises again when the new end passes;
//   - nothing for an end still ahead, an unstarted or decided track, a member who left, was deleted or is on the Client
//     role (by its id), or an org with People Ops off;
//   - a verdict that lands between the raise and the read after it: the row is resolved at once (system:closed), uncounted;
//   - the claim fails CLOSED.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    claim: 'ran' as 'ran' | 'held' | 'unavailable',
    claims: [] as string[],
    onNotify: null as null | ((input: Record<string, unknown>) => void),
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
        h.onNotify?.(input);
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
import { runPeopleOpsDaily, PROBATION_REVIEW_CLAIM } from '../lib/db/sweeps/peopleOps';
import { PROBATION_REVIEW_SOURCE, PROBATION_REVIEW_WORDS } from '../lib/db/departureNotices';

const ORG = '00000000-0000-4000-8000-0000000000f1';
const OFF = '00000000-0000-4000-8000-0000000000f2';
const NOW = Date.parse('2026-12-20T00:25:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = (id: string, over: Row = {}): Row => ({
    id, features: {}, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free', ...over,
});
const ROLE = { admin: 1, dispatcher: 2, member: 3, client: 4 } as const;
/** People Ops managers: one on the Member role (a peer of a Member on probation), one on the system Admin role. */
const MGR = { peer: 70, admin: 71 } as const;
const M = { due: 10, ahead: 11, unstarted: 12, decided: 13, departed: 14, deleted: 15, client: 16, off: 17 } as const;
const T = { due: uuid(1), ahead: uuid(2), unstarted: uuid(3), decided: uuid(4), departed: uuid(5), deleted: uuid(6), client: uuid(7), off: uuid(8) } as const;
const person = (id: number, o: string, over: Row = {}): Row => ({ id, organization_id: o, role_id: ROLE.member, departed_at: null, deleted_at: null, ...over });
const track = (id: string, o: string, userId: number, over: Row = {}): Row => ({
    id, organization_id: o, user_id: userId, started_at: iso(NOW - 40 * DAY), ends_at: iso(NOW - DAY), verdict: null, extended_at: null, ...over,
});

beforeEach(() => {
    h.notices.length = 0;
    h.resolves.length = 0;
    h.claims.length = 0;
    h.claim = 'ran';
    h.onNotify = null;
    h.holders = { 'hr:manager': [MGR.peer] };
    h.db = makeFakeDb({
        organizations: [org(ORG), org(OFF, { features: { hr: { enabled: false } } })],
        pricing_tiers: [{ tier_name: 'free', max_members: 20, is_active: true }],
        roles: (['Admin', 'Dispatcher', 'Member', 'Client'] as const).flatMap((name, i) => [ORG, OFF].map((o, j) => ({
            id: j * 10 + i + 1, organization_id: o, name, is_system: true,
        }))),
        users: [
            person(M.due, ORG), person(M.ahead, ORG), person(M.unstarted, ORG), person(M.decided, ORG),
            person(M.departed, ORG, { departed_at: iso(NOW - 2 * DAY) }), person(M.deleted, ORG, { deleted_at: iso(NOW - 2 * DAY) }),
            person(M.client, ORG, { role_id: ROLE.client }), person(M.off, OFF, { role_id: 13 }),
            person(MGR.peer, ORG), person(MGR.admin, ORG, { role_id: ROLE.admin }),
        ],
        hr_onboarding_tracks: [
            track(T.due, ORG, M.due),
            track(T.ahead, ORG, M.ahead, { ends_at: iso(NOW + DAY) }),
            track(T.unstarted, ORG, M.unstarted, { started_at: null, ends_at: null }),
            track(T.decided, ORG, M.decided, { verdict: 'confirm' }),
            track(T.departed, ORG, M.departed),
            track(T.deleted, ORG, M.deleted),
            track(T.client, ORG, M.client),
            track(T.off, OFF, M.off),
        ],
        notifications: [],
        security_clearances: [], hr_applications: [], hr_application_logs: [], organization_bans: [], sanction_actions: [], sweep_actions: [],
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

const raised = () => h.notices.filter((n) => n.source === PROBATION_REVIEW_SOURCE);
const raisedFor = (trackId: string) => raised().filter((n) => n.sourceId === trackId);

describe('people_ops_daily owes a probation decision at its end', () => {
    it('one owed row per ended track, to hr:manager, bell only, the member left out, the whole audience signalled', async () => {
        const r = await runPeopleOpsDaily(NOW);
        expect(r.failed).toBe(false);
        expect(raised().map((n) => n.sourceId)).toEqual([T.due]);
        expect(raised()[0]).toMatchObject({
            organizationId: ORG, to: { users: [MGR.peer] }, kind: 'action', category: 'work', type: PROBATION_REVIEW_SOURCE,
            title: PROBATION_REVIEW_WORDS.title, body: PROBATION_REVIEW_WORDS.body, link: '?view=people-ops&page=onboarding', push: false,
            signal: 'audience', signalAudience: { permission: 'hr:manager' },
        });
        // Generic: no member named.
        expect(JSON.stringify(raised()[0])).not.toMatch(/Member \d/);
        expect(r.probations).toBe(1);
        expect(h.db.tables.sweep_actions).toEqual([
            expect.objectContaining({ organization_id: ORG, job: 'people_ops_daily', subject: 'probation_review', outcome: 'told', count: 1, record_id: null }),
        ]);
        expect(h.claims).toContain(PROBATION_REVIEW_CLAIM);
        expect(h.db.writes('hr_onboarding_tracks')).toHaveLength(0);
    });

    it('raised once per end: open, or answered with the end unmoved, raises nothing; an Extend raises again at the new end', async () => {
        await runPeopleOpsDaily(NOW);
        await runPeopleOpsDaily(NOW + DAY);
        expect(raisedFor(T.due)).toHaveLength(1);
        for (const n of h.db.tables.notifications) n.resolved_at = iso(NOW + DAY);
        await runPeopleOpsDaily(NOW + 2 * DAY);
        expect(raisedFor(T.due)).toHaveLength(1);
        // Extend: the end moves 30 days on; nothing until it passes, then once.
        const t = h.db.tables.hr_onboarding_tracks.find((r) => r.id === T.due) as Row;
        Object.assign(t, { ends_at: iso(NOW + 32 * DAY), extended_at: iso(NOW + 2 * DAY) });
        await runPeopleOpsDaily(NOW + 10 * DAY);
        expect(raisedFor(T.due)).toHaveLength(1);
        vi.setSystemTime(NOW + 33 * DAY);
        await runPeopleOpsDaily(NOW + 33 * DAY);
        expect(raisedFor(T.due)).toHaveLength(2);
        // The one Extend is spent: the second review offers confirm or part ways only.
        expect(raisedFor(T.due).map((n) => n.body)).toEqual([PROBATION_REVIEW_WORDS.body, PROBATION_REVIEW_WORDS.bodyExtended]);
        expect(PROBATION_REVIEW_WORDS.bodyExtended).not.toMatch(/extend/i);
    });

    it('nothing for an end ahead, an unstarted or decided track, a member gone or on the Client role, or People Ops off', async () => {
        await runPeopleOpsDaily(NOW);
        const ids = raised().map((n) => n.sourceId);
        for (const id of [T.ahead, T.unstarted, T.decided, T.departed, T.deleted, T.client, T.off]) expect(ids).not.toContain(id);
    });

    it('a verdict landing between the raise and the read after it: resolved at once, system:closed, not counted', async () => {
        h.onNotify = (input) => {
            if (input.sourceId === T.due) (h.db.tables.hr_onboarding_tracks.find((r) => r.id === T.due) as Row).verdict = 'confirm';
        };
        const r = await runPeopleOpsDaily(NOW);
        expect(raised()).toHaveLength(1);
        expect(h.resolves).toEqual([expect.objectContaining({
            organizationId: ORG, source: PROBATION_REVIEW_SOURCE, sourceId: T.due, resolvedBy: { by: 'system', reason: 'closed' }, scope: 'group',
            signal: 'audience', signalAudience: { permission: 'hr:manager' },
        })]);
        expect(r.probations).toBe(0);
    });

    it('the claim fails CLOSED: another holder raises nothing; an unreadable lease layer raises nothing and reports a failure', async () => {
        h.claim = 'held';
        expect((await runPeopleOpsDaily(NOW)).failed).toBe(false);
        expect(raised()).toHaveLength(0);
        h.claim = 'unavailable';
        expect((await runPeopleOpsDaily(NOW)).failed).toBe(true);
        expect(raised()).toHaveLength(0);
    });

    it('a tracks read that fails raises nothing and reports a failure', async () => {
        h.db.fail = (c) => (c.table === 'hr_onboarding_tracks' ? { code: '57014', message: 'timeout' } : null);
        expect((await runPeopleOpsDaily(NOW)).failed).toBe(true);
        expect(raised()).toHaveLength(0);
    });
});

describe('a probation review goes to the managers its verdict accepts', () => {
    it('a member above a manager: owed only to the managers who may decide it; none, to them all, told why', async () => {
        h.holders = { 'hr:manager': [MGR.peer, MGR.admin] };
        (h.db.tables.users.find((u) => u.id === M.due) as Row).role_id = ROLE.dispatcher;
        await runPeopleOpsDaily(NOW);
        // The Member-role manager is below a Dispatcher (assertBelowActor, peers): only the Admin role's holder may decide it.
        expect(raisedFor(T.due)).toEqual([expect.objectContaining({ to: { users: [MGR.admin] }, body: PROBATION_REVIEW_WORDS.body })]);

        h.notices.length = 0;
        for (const n of h.db.tables.notifications) n.resolved_at = iso(NOW);
        (h.db.tables.hr_onboarding_tracks.find((t) => t.id === T.due) as Row).ends_at = iso(NOW + DAY / 2);
        h.holders = { 'hr:manager': [MGR.peer] };
        await runPeopleOpsDaily(NOW + DAY);
        expect(raisedFor(T.due)).toEqual([expect.objectContaining({
            to: { permission: 'hr:manager' }, body: PROBATION_REVIEW_WORDS.nobody, excludeUserIds: [M.due],
        })]);
    });
});
