/**
 * Every path that closes a probation resolves its owed "A probation needs a decision". Through the REAL dispatcher and
 * writer on the case world (tests/fixtures/peopleOpsCaseWorld.ts).
 *   - each verdict (Confirm, Extend, Part ways) resolves the track's review in the decider's name, signalling hr:manager's
 *     whole audience, never the rows it closed; a refused verdict resolves nothing;
 *   - the track ending with its member (left, deleted, moved to the Client role: endOwnTracksOf) resolves it too.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any }));

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/departure', () => ({ recordOrOweDeparture: async () => 'owed' }));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async () => false,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));

const { W, ORG, U, resetWorld } = await import('./fixtures/peopleOpsCaseWorld');
const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { PROBATION_REVIEW_SOURCE, endOwnTracksOf } = await import('../lib/db/departureNotices');

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown>) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const as = (id: number, permissions: string[]) => {
    h.user = { id, auth_user_id: `auth-${id}`, organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null };
};
const TRACK = '00000000-0000-4000-8000-000000000802';
const DAY = 86_400_000;
const reviewResolves = () => W.resolves.filter((r) => r.source === PROBATION_REVIEW_SOURCE && r.sourceId === TRACK);

beforeEach(() => {
    resetWorld();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    perUserActionLimiter._reset();
    W.db.tables.hr_settings = [{ organization_id: ORG, probation_days: 30, version: 0 }];
    W.db.tables.hr_onboarding_tracks = [{
        id: TRACK, organization_id: ORG, user_id: U.subject, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z',
        started_at: '2026-10-02T00:00:00.000Z', ends_at: new Date(Date.now() - DAY).toISOString(), sponsor_user_id: null,
        extended_at: null, verdict: null,
    }];
});

describe('each verdict resolves the owed probation decision', () => {
    it.each(['confirm', 'extend', 'part_ways'])('%s: resolved in the decider\'s name, the whole audience signalled', async (verdict) => {
        as(U.owner, ['hr:manager']);
        const res = await dispatch('hr:probation_verdict', { trackId: TRACK, verdict, reason: 'Reviewed at the end' });
        expect(res.statusCode).toBe(200);
        expect(reviewResolves()).toEqual([expect.objectContaining({
            organizationId: ORG, resolvedBy: { by: 'user', userId: U.owner }, scope: 'group',
            signal: 'audience', signalAudience: { permission: 'hr:manager' },
        })]);
    });

    it('a refused verdict (no reason) resolves nothing', async () => {
        as(U.owner, ['hr:manager']);
        const res = await dispatch('hr:probation_verdict', { trackId: TRACK, verdict: 'confirm', reason: ' ' });
        expect(res.statusCode).toBe(400);
        expect(reviewResolves()).toEqual([]);
    });
});

describe('the track ending with its member resolves it', () => {
    it('left, deleted or moved to the Client role (endOwnTracksOf)', async () => {
        expect(await endOwnTracksOf(ORG, U.subject, 'left', { by: 'system', reason: 'member_left' })).toEqual([TRACK]);
        expect(reviewResolves()).toEqual([expect.objectContaining({ resolvedBy: { by: 'system', reason: 'member_left' }, scope: 'group' })]);
    });
});
