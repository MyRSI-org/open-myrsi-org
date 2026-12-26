import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The `personnel:` namespace through the REAL dispatcher
// =============================================================================
// api/services.ts routes both profile writes; the handlers (api/actions/personnel.ts) pass NAMED
// fields to lib/db/memberProfiles.ts (spied here). What the path guarantees:
//   - a Client (the system Client ROLE) is refused both, however their role drifted — the namespace is
//     the ONLY thing between a Client and personnel:update_profile, which sits on user:manage:self;
//   - the profile write is the CALLER's own row: `userId` and `organizationId` are forced, and only the
//     seven profile keys reach the writer (a payload's user_id / organization_id / updated_by never do);
//   - an officer's clear needs admin:user:update; the clearer is the forced caller, the target a
//     target (not forced), and nothing but the field name travels;
//   - a locked org refuses both, like every other org write (the namespace is not lock-exempt).

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    enforcement: { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null } as any,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return result; };
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => h.enforcement,
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    updateMyProfile: spy('updateMyProfile', { introShown: false, weekShown: false, tzShown: false, hasTimezone: false, raw: { intro: null, weekDays: null, weekNote: null } }),
    clearProfileField: spy('clearProfileField', undefined),
    setAway: spy('setAway', { startsOn: '2026-10-16', endsOn: '2026-11-03' }),
    endAway: spy('endAway', null),
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, PROTECTED_PREFIXES, CLIENT_DENIED_NAMESPACES, isLockExemptAction, perUserActionLimiter } = await import('../api/services');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, roleId: 2, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, roleId: 1, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member(['user:view:roster', 'request:accept']);
    h.enforcement = { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null };
    h.audits = [];
    h.calls = [];
    perUserActionLimiter._reset();
});

describe('the namespace is protected, Client-denied and not lock-exempt', () => {
    it('is wired as the brief says', () => {
        expect(PROTECTED_PREFIXES).toContain('personnel:');
        expect(CLIENT_DENIED_NAMESPACES).toContain('personnel:');
        expect(fullPermissionMap['personnel:update_profile']).toBe('user:manage:self');
        expect(fullPermissionMap['personnel:clear_profile_field']).toBe('admin:user:update');
        expect(isLockExemptAction('personnel:update_profile')).toBe(false);
        expect(isLockExemptAction('personnel:clear_profile_field')).toBe(false);
    });
});

// The member's own away spell, mapped and refused as the profile is.
describe('personnel:set_away and personnel:end_away', () => {
    it('are self-only (user:manage:self), Client-denied and not lock-exempt', () => {
        expect(fullPermissionMap['personnel:set_away']).toBe('user:manage:self');
        expect(fullPermissionMap['personnel:end_away']).toBe('user:manage:self');
        expect(isLockExemptAction('personnel:set_away')).toBe(false);
        expect(isLockExemptAction('personnel:end_away')).toBe(false);
    });

    it("set writes the CALLER's spell: userId and org forced, only the two days travel (a target is ignored)", async () => {
        const res = await dispatch('personnel:set_away', {
            userId: 999, targetUserId: 7, organizationId: 'org-evil', created_by: 999, startsOn: '2026-10-16', endsOn: '2026-11-03', reason: 'x',
        });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['setAway', [ORG, 6, { startsOn: '2026-10-16', endsOn: '2026-11-03' }]]]);
    });

    it("end ends the CALLER's spell and takes nothing else from the payload", async () => {
        const res = await dispatch('personnel:end_away', { userId: 999, targetUserId: 7 });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['endAway', [ORG, 6]]]);
    });

    it('a Client is refused both, however their role drifted, and nothing runs', async () => {
        h.user = client(['user:view:roster', 'user:manage:self']);
        for (const action of ['personnel:set_away', 'personnel:end_away']) {
            const res = await dispatch(action, { startsOn: '2026-10-16', endsOn: '2026-11-03' });
            expect(res.statusCode, action).toBe(403);
        }
        expect(h.calls).toEqual([]);
    });
});

describe('personnel:update_profile', () => {
    it('writes the CALLER\'s row: userId and org forced, only the seven profile keys travel', async () => {
        const res = await dispatch('personnel:update_profile', {
            userId: 999, organizationId: 'org-evil', user_id: 999, organization_id: 'org-evil', updated_by: 1,
            callsign: 'Magpie', introShown: true, weekDays: 5, isAdmin: true,
        });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['updateMyProfile', [ORG, 6, { callsign: 'Magpie', introShown: true, weekDays: 5 }]]]);
    });

    it('a key the caller did not send is not in the PATCH (never nulled)', async () => {
        await dispatch('personnel:update_profile', { tzShown: false });
        // Own keys, not just values: an unsent key present as `undefined` would reach the writer's
        // has() check as a key that WAS sent.
        expect(Object.keys(h.calls[0][1][2] as object)).toEqual(['tzShown']);
        expect(h.calls[0][1][2]).toStrictEqual({ tzShown: false });
    });

    it('a Client is refused, however their role drifted, and the writer never runs', async () => {
        h.user = client(['user:view:roster', 'user:toggle_duty', 'admin:user:update']);
        const res = await dispatch('personnel:update_profile', { callsign: 'Magpie' });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.calls).toEqual([]);
        expect(h.audits.some((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
    });

    it('a locked org refuses it (ORG_LOCKED), like every other org write', async () => {
        h.enforcement = { ...h.enforcement, locked: true, lockedSince: '2026-09-01T00:00:00.000Z' };
        const res = await dispatch('personnel:update_profile', { callsign: 'Magpie' });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_LOCKED');
        expect(h.calls).toEqual([]);
    });
});

describe('personnel:clear_profile_field', () => {
    it('needs admin:user:update', async () => {
        const res = await dispatch('personnel:clear_profile_field', { targetUserId: 20, field: 'callsign' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('the officer is the forced caller; the target is the payload\'s; only the field name travels', async () => {
        h.user = member(['user:view:roster', 'admin:user:update']);
        const res = await dispatch('personnel:clear_profile_field', { targetUserId: 20, field: 'intro', clearedBy: 1, value: 'x', userId: 1 });
        expect(res.statusCode).toBe(200);
        expect(h.calls).toEqual([['clearProfileField', [ORG, { targetUserId: 20, field: 'intro', clearedBy: 6 }]]]);
    });

    it('a field outside the list is refused before the writer', async () => {
        h.user = member(['admin:user:update']);
        const res = await dispatch('personnel:clear_profile_field', { targetUserId: 20, field: 'name' });
        expect(res.statusCode).not.toBe(200);
        expect(h.calls).toEqual([]);
    });

    it('a Client holding admin:user:update by drift is refused', async () => {
        h.user = client(['admin:user:update']);
        const res = await dispatch('personnel:clear_profile_field', { targetUserId: 20, field: 'intro' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    // A malformed id used to reach the writer as NaN and come back as a SecurityDenial audited
    // `authz.cross_org.denied` — a false cross-tenant signal in the security stream for what is a
    // bad payload. It is a 400 now, with no audit record, before any lookup.
    it.each([['a string', '20'], ['missing', undefined], ['zero', 0], ['a fraction', 2.5], ['negative', -4]])(
        'a malformed target id (%s) is a 400 with no audit record, and the writer never runs', async (_label, targetUserId) => {
            h.user = member(['user:view:roster', 'admin:user:update']);
            const res = await dispatch('personnel:clear_profile_field', { targetUserId, field: 'intro' });
            expect(res.statusCode).toBe(400);
            expect(res.body).toMatchObject({ success: false, message: 'That member was not found.' });
            expect(h.audits).toEqual([]);
            expect(h.calls).toEqual([]);
        });
});
