// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeSink, ORG_A, spec } from './helpers/liveSink';

// =============================================================================
// The live minute pass reads each streamed org's row ONCE (16.0.6 perf, the Supabase volume plan item 3). Before, a pass
// read the row for the context (contextForOrg) and again for the enforcement verdict: 2 organizations statements an org a
// minute. contextAndEnforcementForOrg reads the context's columns and ORG_ENFORCEMENT_COLS together and judges the verdict
// with orgEnforcementFromRow, the very rule getOrgEnforcement runs, over that row: never staler than the cache (it is the
// row just read), never written into it, and a tier that cannot be read still holds every member (503) as before.
//
// Measured here on the fake PostgREST: one pass over an org with three streamed members, before (the pass on
// getOrgEnforcement) 2 organizations statements, after 1. The parity cases drive both reads over the same rows.
//
// Mutation-proved: the minute pass switched back to db.getOrgEnforcement (the count case reads 2); ORG_ENFORCEMENT_COLS
// dropped from the context read (the parity cases differ: member_count unread is counted live, the cap and grace unread);
// orgEnforcementFromRow's suspended or lock rule changed in one of the two readers (the parity cases differ).
// =============================================================================

const fake = vi.hoisted(() => ({ pg: null as unknown as ReturnType<typeof import('./helpers/fakePostgrest').makeFakePostgrest> }));
const h = vi.hoisted(() => ({ dbEnforcementAsked: 0 }));

vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const { makeFakePostgrest: make } = await import('./helpers/fakePostgrest');
    fake.pg = make();
    // common.ts reads the roles through its own client: the Client role is placed here (the live count leaves Clients out).
    return { ...actual, supabase: fake.pg.supabase, getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }) };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db/platformBanList.js', () => ({ platformBanned: async () => false }));
// The pass's other reads (members, bans, the watermark, the Client role) are the db layer's own seams, answered here; the
// org row is the real lib/context.ts over the fake. getOrgEnforcement, were the pass to ask it, is the real one too, counted.
vi.mock('../lib/db', async () => {
    const orgs = await import('../lib/db/organizations');
    return {
        getMembersForLiveRecheck: async (org: string, ids: number[]) =>
            new Map(ids.map((id) => [id, { id, organizationId: org, roleId: 2, permissions: [], role: 'Member', tokensValidFrom: null, discordId: null }])),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
        findActiveBansFor: async () => new Map(),
        grantingPolicyMemo: () => new Map(),
        batchedSeatSource: () => async () => [],
        LIVE_RECHECK_MEMBER_CHUNK: 200,
        resolveActingUser: async (u: unknown) => u,
        getOrgEnforcement: async (org: string) => { h.dbEnforcementAsked++; return orgs.getOrgEnforcement(org); },
        getPlatformSettings: async () => ({}),
    };
});

const { contextAndEnforcementForOrg, contextForOrg, ORG_SELECT_COLS } = await import('../lib/context');
const { getOrgEnforcement, invalidateOrgEnforcementCache, ORG_ENFORCEMENT_COLS } = await import('../lib/db/organizations');
const { cache } = await import('../lib/cache');
const { liveHub } = await import('../lib/live/hub');
const recheck = await import('../lib/live/recheck');

const TIERS = [
    { tier_name: 'free', is_active: true, min_members: 0, max_members: 20 },
    { tier_name: 'unlimited', is_active: true, min_members: 0, max_members: null },
];
const orgRow = (over: Record<string, unknown> = {}) => ({
    id: ORG_A, slug: 'alpha', owner_id: 'owner-auth', subscription_status: 'active',
    suspended_at: null, over_cap_grace_until: null, member_count: 5, pricing_tier: 'free', ...over,
});
const orgReads = () => fake.pg.calls.filter((c) => c.table === 'organizations').length;

beforeEach(() => {
    fake.pg.reset();
    fake.pg.project = true; // a column the read forgot to select is missing, as on the real server
    fake.pg.tables.pricing_tiers = TIERS.map((t) => ({ ...t }));
    fake.pg.tables.users = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, organization_id: ORG_A, role_id: i < 3 ? 9 : 2, deleted_at: null, departed_at: null }));
    h.dbEnforcementAsked = 0;
    invalidateOrgEnforcementCache(ORG_A);
    cache.invalidate('tier_limits:free');
    cache.invalidate('tier_limits:unlimited');
    recheck.resetLiveRecheckForTests();
});
afterEach(() => {
    for (const s of liveHub.streams()) liveHub.end(s, 'access');
});

const ROWS: Array<[string, Record<string, unknown>]> = [
    ['an org in good standing', {}],
    ['a suspended org', { suspended_at: '2026-12-01T00:00:00Z' }],
    ['an org over its cap inside its grace', { member_count: 30, over_cap_grace_until: '2099-01-01T00:00:00Z' }],
    ['an org over its cap past its grace (locked)', { member_count: 30, over_cap_grace_until: '2026-01-01T00:00:00Z' }],
    ['an org over its cap with no grace ever set (locked)', { member_count: 30 }],
    ['an org with no tier named (free)', { pricing_tier: null }],
    ['an org on a tier with no cap', { pricing_tier: 'unlimited', member_count: 5000 }],
    ['a counter never backfilled (counted live)', { member_count: null }],
];

describe('contextAndEnforcementForOrg: the enforcement verdict is getOrgEnforcement\'s rule over the same row', () => {
    for (const [name, over] of ROWS) {
        it(`${name}: the two reads agree`, async () => {
            fake.pg.tables.organizations = [orgRow(over)];
            const { ctx, enforcement } = await contextAndEnforcementForOrg(ORG_A);
            const fromPass = await enforcement();
            invalidateOrgEnforcementCache(ORG_A);
            const fromDispatcher = await getOrgEnforcement(ORG_A);
            expect(fromPass).toEqual(fromDispatcher);
            // The context is contextForOrg's, from the same row.
            expect(ctx).toEqual(await contextForOrg(ORG_A));
        });
    }

    it('a tier that cannot be read rejects the verdict (the member admission holds, 503) in both reads, never "not locked"', async () => {
        fake.pg.tables.organizations = [orgRow({ pricing_tier: 'retired-tier' })];
        const { ctx, enforcement } = await contextAndEnforcementForOrg(ORG_A);
        expect(ctx.type).toBe('TENANT');
        await expect(enforcement()).rejects.toThrow();
        await expect(getOrgEnforcement(ORG_A)).rejects.toThrow();
    });

    it('no org: UNKNOWN context, and a verdict that rejects (never "unenforced")', async () => {
        fake.pg.tables.organizations = [];
        const { ctx, enforcement } = await contextAndEnforcementForOrg(ORG_A);
        expect(ctx).toEqual({ type: 'UNKNOWN' });
        await expect(enforcement()).rejects.toThrow();
    });

    it('a failed read throws (could not tell), as contextForOrg does', async () => {
        fake.pg.tables.organizations = [orgRow()];
        fake.pg.failOn('organizations', 1);
        await expect(contextAndEnforcementForOrg(ORG_A)).rejects.toThrow();
    });

    it('selects exactly the context columns and ORG_ENFORCEMENT_COLS, and asks the verdict once however often it is asked', async () => {
        fake.pg.tables.organizations = [orgRow({ member_count: null })];
        const { enforcement } = await contextAndEnforcementForOrg(ORG_A);
        expect(orgReads()).toBe(1);
        const usersBefore = fake.pg.calls.filter((c) => c.table === 'users').length;
        const [a, b] = await Promise.all([enforcement(), enforcement()]);
        expect(a).toBe(b);
        // One live count for a counter never backfilled, not one per gate that asks.
        expect(fake.pg.calls.filter((c) => c.table === 'users').length - usersBefore).toBe(1);
        for (const col of ORG_ENFORCEMENT_COLS.split(',').map((c) => c.trim())) expect(Object.keys(fake.pg.calls[0].rows?.[0] ?? {})).toContain(col);
    });

    it('names each column once (suspended_at is both the context\'s and the verdict\'s)', () => {
        const cols = ORG_SELECT_COLS.split(',').map((c) => c.trim());
        expect(new Set(cols).size).toBe(cols.length);
        for (const col of ['id', 'slug', 'owner_id', 'subscription_status', ...ORG_ENFORCEMENT_COLS.split(',').map((c) => c.trim())]) expect(cols).toContain(col);
    });

    it('is never written into getOrgEnforcement\'s cache (the dispatcher reads its own)', async () => {
        fake.pg.tables.organizations = [orgRow()];
        const { enforcement } = await contextAndEnforcementForOrg(ORG_A);
        await enforcement();
        expect(cache.get(`org_enforcement:${ORG_A}`)).toBeFalsy();
    });
});

describe('the minute pass reads each streamed org\'s row once', () => {
    function openStream(memberId: number, address: string) {
        const sink = new FakeSink();
        const opened = liveHub.open(spec({ memberId, address, sessionIssuedAtMs: Date.now() - 1_000 }), sink);
        if (!opened.ok) throw new Error('not opened');
        return sink;
    }

    it('one org, three member streams: 1 organizations statement a pass (before: 2), the dispatcher\'s enforcement read never asked', async () => {
        fake.pg.tables.organizations = [orgRow()];
        const sinks = [openStream(1, '198.51.100.1'), openStream(2, '198.51.100.2'), openStream(3, '198.51.100.3')];
        fake.pg.calls.length = 0;
        await recheck.minutePass(liveHub);
        expect(orgReads()).toBe(1);
        expect(h.dbEnforcementAsked).toBe(0);
        for (const s of sinks) expect(s.ended).toBe(false);
    });

    it('a suspension in the row ends the org\'s streams at the pass, whatever the dispatcher\'s cache holds (never staler)', async () => {
        fake.pg.tables.organizations = [orgRow()];
        // The dispatcher's cache read the org before the suspension.
        await getOrgEnforcement(ORG_A);
        fake.pg.tables.organizations = [orgRow({ suspended_at: '2026-12-01T00:00:00Z' })];
        const sink = openStream(1, '198.51.100.1');
        await recheck.minutePass(liveHub);
        await vi.waitFor(() => expect(sink.ended).toBe(true));
    });

    it('a tier read that fails holds the org\'s streams (could not tell), never ends them', async () => {
        fake.pg.tables.organizations = [orgRow()];
        fake.pg.failOn('pricing_tiers', 1);
        const sink = openStream(1, '198.51.100.1');
        await recheck.minutePass(liveHub);
        expect(sink.ended).toBe(false);
        const stream = liveHub.streams().find((s) => s.memberId === 1);
        expect(stream?.holds).toBe(1);
    });
});
