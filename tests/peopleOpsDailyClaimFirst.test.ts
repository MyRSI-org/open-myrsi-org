import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The people_ops_daily sweep: a ban appeal whose ban ended is closed, once
// =============================================================================
// The spine's resolve is captured. withCronLease FAILS OPEN, so two replicas can run one tick; the case is claimed on
// its outcome, and only the run whose UPDATE flipped it writes the line, resolves and counts. Pinned.
//   - an open appeal (outcome NULL, or referred to command) whose ban was lifted or ran out is closed exactly once (two
//     replicas at once, then a third tick): one system line, the appeal's `ban` row and the case's own owed rows
//     resolved as system:expired, one id-less hr_update per org, one count line per org;
//   - a running ban, a decided appeal, a case with no ban, a ban of another org, another kind of case and a suspended
//     org's appeal are left as they are;
//   - the org listing failing closes nothing.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    resolves: [] as Array<Record<string, unknown>>,
    broadcasts: [] as Array<{ channel: string; event: string; payload: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    // The channel handle is pooled across tests (lib/db/common.ts), so broadcasts land in one recorder, not a db's.
    supabase: new Proxy({}, {
        get: (_t, k) => (k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k]),
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ written: 0 })),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return { resolved: 0 }; }),
}));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import { runPeopleOpsDaily, BAN_ENDED_WORDS, banEnded } from '../lib/db/sweeps/peopleOps';
import { CRON_JOBS } from '../lib/cronJobs';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const SUSPENDED = '00000000-0000-4000-8000-0000000000a2';
const NOW = Date.parse('2026-10-16T00:25:00.000Z');
const PAST = '2026-10-10T00:00:00.000Z';
const FUTURE = '2026-12-01T00:00:00.000Z';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const C = {
    lifted: id(1), ranOut: id(2), referred: id(3), running: id(4), decided: id(5), noBan: id(6), foreignBan: id(7),
    conduct: id(8), suspended: id(9),
} as const;

const appeal = (caseId: string, org: string, banId: number | null, over: Row = {}): Row => ({
    id: caseId, organization_id: org, kind: 'ban_appeal', ban_id: banId, outcome: null, sensitivity: 'restricted', ...over,
});
const ban = (banId: number, org: string, over: Row = {}): Row => ({ id: banId, organization_id: org, lifted_at: null, expires_at: null, ...over });

beforeEach(() => {
    h.resolves.length = 0;
    h.broadcasts.length = 0;
    h.db = makeFakeDb({
        organizations: [
            { id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 3, over_cap_grace_until: null, pricing_tier: 'free' },
            { id: SUSPENDED, features: {}, suspended_at: PAST, subscription_status: 'active', member_count: 1, over_cap_grace_until: null, pricing_tier: 'free' },
        ],
        pricing_tiers: [{ tier_name: 'free', max_members: 20, is_active: true }],
        organization_bans: [
            ban(71, ORG, { lifted_at: PAST }),
            ban(72, ORG, { expires_at: PAST }),
            ban(73, ORG, { lifted_at: PAST }),
            ban(74, ORG, { expires_at: FUTURE }),
            ban(75, ORG, { lifted_at: PAST }),
            ban(76, SUSPENDED, { lifted_at: PAST }),
            ban(79, SUSPENDED, { lifted_at: PAST }),
        ],
        hr_applications: [
            appeal(C.lifted, ORG, 71),
            appeal(C.ranOut, ORG, 72),
            appeal(C.referred, ORG, 73, { outcome: 'referred_command' }),
            appeal(C.running, ORG, 74),
            appeal(C.decided, ORG, 75, { outcome: 'appeal_declined' }),
            appeal(C.noBan, ORG, null),
            appeal(C.foreignBan, ORG, 76),
            { id: C.conduct, organization_id: ORG, kind: 'conduct', ban_id: null, outcome: null, sensitivity: 'routine' },
            appeal(C.suspended, SUSPENDED, 79),
        ],
        organization_ban_appeals: [
            { id: 501, organization_id: ORG, case_id: C.lifted },
            { id: 502, organization_id: ORG, case_id: C.ranOut },
            { id: 503, organization_id: ORG, case_id: C.referred },
            { id: 504, organization_id: ORG, case_id: C.running },
        ],
        hr_application_logs: [],
        sweep_actions: [],
    });
    // An org signal reaches the shared sink, not a channel; routed to this file's one recorder (after the fake,
    // which routes to its own on construction).
    routeRealtimeSignals((s) => { h.broadcasts.push(asSent(s)); });
});

const kase = (caseId: string) => h.db.tables.hr_applications.find((r) => r.id === caseId)!;
const linesOf = (caseId: string) => h.db.tables.hr_application_logs.filter((r) => r.application_id === caseId);
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('people_ops_daily: a ban appeal whose ban ended is closed once (claim-first)', () => {
    it('is a daily CRON_JOBS row', () => {
        expect(CRON_JOBS.people_ops_daily).toMatchObject({ schedule: '25 0 * * *', intervalSeconds: 86_400 });
    });

    it('two replicas at once close each due appeal exactly once; a third tick closes nothing', async () => {
        const [a, b] = await Promise.all([runPeopleOpsDaily(NOW), runPeopleOpsDaily(NOW)]);
        expect(a.closed + b.closed).toBe(3);
        expect(a.failed || b.failed).toBe(false);
        for (const c of [C.lifted, C.ranOut, C.referred]) {
            expect(kase(c)).toMatchObject({ outcome: 'closed', outcome_reason: BAN_ENDED_WORDS.reason, decided_by: null });
            expect(linesOf(c)).toHaveLength(1);
            expect(linesOf(c)[0]).toMatchObject({ user_id: null, entry_kind: 'system', internal: true, message: BAN_ENDED_WORDS.line });
        }
        // The appeal's v15 owed row, once per appeal, closed by the system as expired.
        const banResolves = h.resolves.filter((r) => r.source === 'ban');
        expect(banResolves.map((r) => r.sourceId).sort()).toEqual(['501', '502', '503']);
        for (const r of banResolves) expect(r).toMatchObject({ organizationId: ORG, resolvedBy: { by: 'system', reason: 'expired' }, scope: 'group' });
        // The case's own owed work (referral, asked response), once per case.
        const caseResolves = h.resolves.filter((r) => r.source !== 'ban');
        expect(caseResolves.map((r) => `${r.source}:${r.sourceId}`).sort()).toEqual(
            [C.lifted, C.ranOut, C.referred].flatMap((c) => [`hr_case_referral:${c}`, `hr_case_response:${c}`]).sort());
        // Each replica logs one count line for what IT closed (no case id); together they count each case once.
        const logged = h.db.tables.sweep_actions;
        expect(logged.length).toBeGreaterThanOrEqual(1);
        for (const l of logged) expect(l).toMatchObject({ organization_id: ORG, job: 'people_ops_daily', outcome: 'expired', record_id: null });
        expect(logged.reduce((n, l) => n + Number(l.count), 0)).toBe(3);

        const third = await runPeopleOpsDaily(NOW);
        expect(third.closed).toBe(0);
        expect(h.db.tables.hr_application_logs).toHaveLength(3);
    });

    it('leaves a running ban, a decided appeal, a case with no ban, another org\'s ban, another kind and a suspended org alone', async () => {
        await runPeopleOpsDaily(NOW);
        expect(kase(C.running).outcome).toBeNull();
        expect(kase(C.decided).outcome).toBe('appeal_declined');
        expect(kase(C.noBan).outcome).toBeNull();
        expect(kase(C.foreignBan).outcome).toBeNull();
        expect(kase(C.conduct).outcome).toBeNull();
        expect(kase(C.suspended).outcome).toBeNull();
        for (const c of [C.running, C.decided, C.noBan, C.foreignBan, C.conduct, C.suspended]) expect(linesOf(c)).toEqual([]);
    });

    it('tells open screens once per org, with no case id (a ban appeal is Restricted)', async () => {
        await runPeopleOpsDaily(NOW);
        await settle();
        const hr = h.broadcasts.filter((x) => x.event === 'hr_update');
        expect(hr).toHaveLength(1);
        expect(hr[0]).toEqual({ channel: `db-staff-${ORG}`, event: 'hr_update', payload: { kind: 'case' } });
    });

    it('closes nothing when the orgs cannot be judged', async () => {
        h.db.fail = (call) => (call.table === 'organizations' ? { code: '57014', message: 'timeout' } : null);
        const r = await runPeopleOpsDaily(NOW);
        expect(r).toMatchObject({ closed: 0, failed: true });
        expect(kase(C.lifted).outcome).toBeNull();
        expect(h.db.writes('hr_applications')).toEqual([]);
    });

    it('half 6: a transfer post that died after its claim is given back, one flagged count line', async () => {
        const T6 = id(60);
        h.db.tables.hr_applications.push({ id: T6, organization_id: ORG, kind: 'transfer', outcome: 'posted', decided_by: 7, decided_at: new Date(NOW - 3_600_000).toISOString(), sensitivity: 'routine' });
        (h.db.tables.hr_transfer_requests ||= []).push({ id: id(61), organization_id: ORG, case_id: T6, user_id: 9, target_unit_id: 2, status: 'Pending' });
        (h.db.tables.users ||= []).push({ id: 9, organization_id: ORG, unit_id: 1 });
        // The post stage's notice, still open (the post never got past its move).
        (h.db.tables.notifications ||= []).push({ id: 1, organization_id: ORG, source: 'hr_transfer_stage', source_id: T6, kind: 'action', resolved_at: null });
        const r = await runPeopleOpsDaily(NOW);
        expect(r.transfers).toBe(1);
        expect(kase(T6)).toMatchObject({ outcome: null, decided_by: null, decided_at: null });
        expect(h.db.tables.sweep_actions.filter((l) => l.subject === 'transfer_post'))
            .toEqual([expect.objectContaining({ organization_id: ORG, outcome: 'flagged', count: 1, record_id: null })]);
        expect((await runPeopleOpsDaily(NOW)).transfers).toBe(0);
    });

    it('a ban ended when it was lifted or its end has passed, not before', () => {
        expect(banEnded({ lifted_at: PAST, expires_at: FUTURE }, NOW)).toBe(true);
        expect(banEnded({ lifted_at: null, expires_at: new Date(NOW).toISOString() }, NOW)).toBe(true);
        expect(banEnded({ lifted_at: null, expires_at: FUTURE }, NOW)).toBe(false);
        expect(banEnded({ lifted_at: null, expires_at: null }, NOW)).toBe(false);
    });
});
