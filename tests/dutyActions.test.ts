import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Duty as a shift: the action layer
// =============================================================================
// The old `user:toggle_duty` ACTION sat under the unprotected `user:` prefix, so
// any authenticated session — a Client included — could flip its own is_duty; the
// admin force-toggle set another member's flag in either direction with no
// attribution. Both are gone. What replaces them, and what this file pins by
// executing the REAL dispatcher (api/services.ts) against a mocked db barrel:
//
//   • `duty:start | top_up | end` under the protected `duty:` prefix, mapped
//     to the EXISTING `user:toggle_duty` permission string (a tier input — the
//     name stays); userId / organizationId are dispatcher-forced, so a handler
//     can only ever touch the caller's own row.
//   • the namespace is Client-refused ABOVE the permission gate, so no
//     grant drifted onto the Client role reaches a handler.
//   • `admin:clear_duty` (attributed clear, request:dispatch — the seeded
//     Dispatcher holds it) replaces `admin:toggle_duty`; targetUserId passes
//     through UNFORCED and UNCOERCED and clearedBy is the forced actor, never the
//     payload's word.
//   • `admin:update_branding_config` re-derives the legacy flag through
//     reconcileDutyMode exactly when the blob carries `dutyMode`.
//   • neither retired action is dispatchable, and the permission map has no
//     stale or missing duty entry (permissionMapCoverage, scoped to this change).
//
// The harness is tests/academyClientGate.test.ts's: lib/db mocked at the barrel,
// context / auth / audit mocked, everything else real — the dispatcher's identity
// forcing (ACTOR_ID_FIELDS + payload.organizationId := ctx.organizationId) is the
// REAL code under test in the "act on the CALLER" block.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    audits: [] as any[],
    dbCalls: [] as Array<{ fn: string; input: unknown }>,
    endResult: true as boolean,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    // The Client boundary the gate consults (system Client ROLE ID in production;
    // its own logic is pinned in tests/clientRoleLock.test.ts).
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    getOrgFeatures: async () => ({}),
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
    // --- the four duty writers (lib/db/duty.ts), recorded with the input they received ---
    startShift: vi.fn(async (input: unknown) => { h.dbCalls.push({ fn: 'startShift', input }); return { id: 's-1' }; }),
    topUpShift: vi.fn(async (input: unknown) => { h.dbCalls.push({ fn: 'topUpShift', input }); return { id: 's-1' }; }),
    endShift: vi.fn(async (input: unknown) => { h.dbCalls.push({ fn: 'endShift', input }); return h.endResult; }),
    clearShift: vi.fn(async (input: unknown) => { h.dbCalls.push({ fn: 'clearShift', input }); return { id: 's-1' }; }),
    // The mode flip: the branding blob write + the flag re-derivation it must trigger.
    updateBrandingConfig: vi.fn(async (config: unknown, organizationId: unknown) => { h.dbCalls.push({ fn: 'updateBrandingConfig', input: { config, organizationId } }); }),
    // The flip reconciles crews, watches and the flag (reconcileDutyMode wraps reconcileDutyFlags).
    reconcileDutyMode: vi.fn(async (organizationId: unknown) => { h.dbCalls.push({ fn: 'reconcileDutyMode', input: organizationId }); return { mode: 'off', onDuty: 0, crewsStoodDown: 0 }; }),
    // The retired writer. Registered on the mock so that if any handler still
    // reached for it, the call would be RECORDED rather than throw "not a function".
    toggleUserDutyStatus: vi.fn(async (...args: unknown[]) => { h.dbCalls.push({ fn: 'toggleUserDutyStatus', input: args }); }),
}));

const services = await import('../api/services');
const handler = services.default;
const { actions, fullPermissionMap, PROTECTED_PREFIXES, PUBLIC_ACTIONS, CLIENT_DENIED_NAMESPACES, LOCK_EXEMPT_ACTIONS, validatePermissionMap } = services;

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const CLIENT = { id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: [], tokensValidFrom: null };
const MEMBER = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: ['user:toggle_duty'], tokensValidFrom: null };
const OFFICER = { id: 7, auth_user_id: 'officer-auth', organizationId: ORG, role: 'Dispatcher', permissions: ['user:toggle_duty', 'request:dispatch'], tokensValidFrom: null };
const ADMIN = { id: 8, auth_user_id: 'admin-auth', organizationId: ORG, role: 'Admin', permissions: ['admin:config:branding'], tokensValidFrom: null };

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
    await handler({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

const DUTY_ACTIONS = ['duty:start', 'duty:top_up', 'duty:end'] as const;
const CREW_ACTIONS = ['duty:form_crew', 'duty:join_crew', 'duty:leave_crew', 'duty:set_seat', 'duty:set_crew', 'duty:set_hull', 'duty:stand_down',
    // The member's own watch verbs.
    'duty:claim_watch', 'duty:drop_watch'];
// The officer's acts in the namespace, each on request:dispatch: the crew stand-down, the bring-on and the watch
// rota's keeper verbs.
const OFFICER_DUTY_ACTIONS: string[] = ['duty:stand_down_crew', 'duty:bring_on', 'duty:add_watches', 'duty:repeat_week', 'duty:remove_watch'];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...MEMBER };
    h.audits = [];
    h.dbCalls = [];
    h.endResult = true;
});

// -----------------------------------------------------------------------------
// Registration + permission map (permissionMapCoverage, scoped to this change)
// -----------------------------------------------------------------------------
describe('registration: the three member actions and the officer clear, and nothing retired', () => {
    it('duty: is a protected prefix and every duty:* action maps to user:toggle_duty', () => {
        expect(PROTECTED_PREFIXES).toContain('duty:');
        // The crew verbs join the shift's three, each on the member's own shift; the one officer act in the namespace
        // (the crew stand-down) sits on the dispatch desk's string, as admin:clear_duty does.
        const registered = Object.keys(actions).filter(a => a.startsWith('duty:') && !OFFICER_DUTY_ACTIONS.includes(a));
        expect(registered.sort()).toEqual([...DUTY_ACTIONS, ...CREW_ACTIONS].sort());
        for (const a of registered) expect(fullPermissionMap[a], `${a} must sit on the tier-input permission`).toBe('user:toggle_duty');
        for (const a of OFFICER_DUTY_ACTIONS) expect(fullPermissionMap[a], `${a} is the officer's act`).toBe('request:dispatch');
        // That is exactly the hole the move closes.
        expect(registered.filter(a => fullPermissionMap[a] === 'user:manage:self')).toEqual([]);
    });

    it('admin:clear_duty is registered on request:dispatch; admin:toggle_duty and user:toggle_duty are gone', () => {
        expect(Object.hasOwn(actions, 'admin:clear_duty')).toBe(true);
        expect(fullPermissionMap['admin:clear_duty']).toBe('request:dispatch');
        expect(Object.hasOwn(actions, 'admin:toggle_duty')).toBe(false);
        expect(Object.hasOwn(actions, 'user:toggle_duty')).toBe(false);
        expect(fullPermissionMap).not.toHaveProperty('admin:toggle_duty');
        expect(fullPermissionMap).not.toHaveProperty('user:toggle_duty');
        expect(PUBLIC_ACTIONS.some(a => a.startsWith('duty:'))).toBe(false);
    });

    it('the boot-time map check reports no missing or stale duty entry', () => {
        const { missing, stale } = validatePermissionMap();
        const dutyish = (a: string) => a.startsWith('duty:') || a.endsWith('toggle_duty') || a === 'admin:clear_duty';
        expect(missing.filter(dutyish)).toEqual([]);
        expect(stale.filter(dutyish)).toEqual([]);
    });

    it('the namespace is Client-refused and the member actions are lock-exempt; the clear is neither', () => {
        expect(CLIENT_DENIED_NAMESPACES).toContain('duty:');
        for (const a of DUTY_ACTIONS) expect(LOCK_EXEMPT_ACTIONS).toContain(a);
        expect(LOCK_EXEMPT_ACTIONS).not.toContain('admin:clear_duty');
    });

    it('the retired actions are not dispatchable at all (400, not a silent handler)', async () => {
        for (const a of ['user:toggle_duty', 'admin:toggle_duty']) {
            const res = await dispatch(a, { targetUserId: 9 });
            expect(res.statusCode, `${a} must be an invalid action`).toBe(400);
        }
        expect(h.dbCalls).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
// The member's own row — dispatcher-forced identity
// -----------------------------------------------------------------------------
describe('duty:start / top_up / end act on the CALLER, whatever the payload says', () => {
    // A crafted payload naming another member AND another org. The handler can
    // only ever reach the authed caller's own row in the tenant the request came
    // in on, because the dispatcher rewrites both before any handler runs.
    const SPOOF = { userId: 999, organizationId: 'org-evil', adminId: 999, actorId: 999, targetUserId: 999 };

    it('duty:start forwards the capability and the forced userId/org — the spoofed ids never reach the db', async () => {
        const res = await dispatch('duty:start', { ...SPOOF, capability: 'Medical' });
        expect(res.statusCode).toBe(200);
        expect(h.dbCalls).toEqual([{ fn: 'startShift', input: { organizationId: ORG, userId: 6, capability: 'Medical' } }]);
    });

    // Going on duty asks only for the role. A stale tab still sends a channel and a location:
    // the start succeeds (not refused) and neither word reaches the db.
    it('duty:start ignores a channel and a location: they are off the allowlist and never forwarded', async () => {
        const res = await dispatch('duty:start', { capability: 'Medical', channel: 'Alpha', location: 'Stanton' });
        expect(res.statusCode).toBe(200);
        expect(h.dbCalls).toEqual([{ fn: 'startShift', input: { organizationId: ORG, userId: 6, capability: 'Medical' } }]);
    });

    it('duty:start with no fields sends the capability as undefined — a plain "on"', async () => {
        await dispatch('duty:start', {});
        expect(h.dbCalls).toEqual([{ fn: 'startShift', input: { organizationId: ORG, userId: 6, capability: undefined } }]);
    });

    it('duty:start with an explicit null forwards it as null (the db contract: null clears, undefined keeps)', async () => {
        await dispatch('duty:start', { capability: null });
        expect(h.dbCalls).toEqual([{ fn: 'startShift', input: { organizationId: ORG, userId: 6, capability: null } }]);
    });

    it('duty:top_up carries only the forced identity', async () => {
        await dispatch('duty:top_up', { ...SPOOF, capability: 'ignored' });
        expect(h.dbCalls).toEqual([{ fn: 'topUpShift', input: { organizationId: ORG, userId: 6 } }]);
    });

    it('duty:end carries only the forced identity and returns the db verdict (false = nothing was live, still 200)', async () => {
        h.endResult = false;
        const res = await dispatch('duty:end', { ...SPOOF });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: false });
        expect(h.dbCalls).toEqual([{ fn: 'endShift', input: { organizationId: ORG, userId: 6 } }]);
    });

    it.each(DUTY_ACTIONS)('%s: a different caller gets THEIR OWN id and org — the same spoof, a different forced identity', async (action) => {
        h.user = { ...OFFICER };
        await dispatch(action, { ...SPOOF });
        expect(h.dbCalls).toHaveLength(1);
        expect(h.dbCalls[0].input).toMatchObject({ organizationId: ORG, userId: 7 });
        expect(JSON.stringify(h.dbCalls[0].input)).not.toMatch(/999|org-evil/);
    });

    it('no ACTOR_ID_FIELDS value from the wire survives into any duty handler input', async () => {
        const spoofed: Record<string, unknown> = {};
        for (const f of services.ACTOR_ID_FIELDS) spoofed[f] = 999;
        for (const a of DUTY_ACTIONS) await dispatch(a, { ...spoofed, organizationId: 'org-evil' });
        expect(h.dbCalls.map(c => c.fn)).toEqual(['startShift', 'topUpShift', 'endShift']);
        for (const c of h.dbCalls) {
            expect(c.input).toMatchObject({ organizationId: ORG, userId: 6 });
            expect(JSON.stringify(c.input)).not.toMatch(/999|org-evil/);
        }
    });

    it('nothing on this path reaches the retired toggle', async () => {
        for (const a of DUTY_ACTIONS) await dispatch(a, {});
        expect(h.dbCalls.map(c => c.fn)).toEqual(['startShift', 'topUpShift', 'endShift']);
    });
});

// -----------------------------------------------------------------------------
// The two gates
// -----------------------------------------------------------------------------
describe('a Client is refused the whole namespace above the permission gate', () => {
    it.each(DUTY_ACTIONS)('%s → 403 authz.client_namespace.denied, ids only, the handler never runs', async (action) => {
        h.user = { ...CLIENT };
        const res = await dispatch(action, {});
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'This area is not available to clients.' });
        const rec = h.audits.filter(a => a.event === 'authz.client_namespace.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({ organizationId: ORG, actorUserId: 5, action });
        expect(h.dbCalls).toEqual([]);
    });

    // The strongest form: the Client role somehow carries the exact permission the
    // action requires (seeder / repair / SQL drift). The role denial must still hold.
    it.each(DUTY_ACTIONS)('%s is refused even when the Client HOLDS user:toggle_duty', async (action) => {
        h.user = { ...CLIENT, permissions: ['user:toggle_duty'] };
        const res = await dispatch(action, {});
        expect(res.statusCode).toBe(403);
        expect(h.audits.some(a => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.dbCalls).toEqual([]);
    });
});

describe('a Member without user:toggle_duty is refused at the permission gate', () => {
    it.each(DUTY_ACTIONS)('%s → 403 authz.permission_denied naming the permission, the handler never runs', async (action) => {
        h.user = { ...MEMBER, permissions: ['request:accept'] };
        const res = await dispatch(action, {});
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'Insufficient permissions' });
        const rec = h.audits.filter(a => a.event === 'authz.permission_denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({ actorUserId: 6, action, requiredPerm: 'user:toggle_duty', organizationId: ORG });
        // Not the Client denial: a Member is refused for the permission, not the role.
        expect(h.audits.some(a => a.event === 'authz.client_namespace.denied')).toBe(false);
        expect(h.dbCalls).toEqual([]);
    });

    it('a Member WITH the permission goes through untouched', async () => {
        const res = await dispatch('duty:start', {});
        expect(res.statusCode).toBe(200);
        expect(h.audits).toEqual([]);
    });
});

// -----------------------------------------------------------------------------
// The officer's clear
// -----------------------------------------------------------------------------
describe('admin:clear_duty — attributed, targeted, gated on request:dispatch', () => {
    it('passes targetUserId through and attributes the clear to the FORCED actor in the FORCED org', async () => {
        h.user = { ...OFFICER };
        const res = await dispatch('admin:clear_duty', { targetUserId: 9, userId: 999, clearedBy: 999, organizationId: 'org-evil' });
        expect(res.statusCode).toBe(200);
        expect(h.dbCalls).toEqual([{ fn: 'clearShift', input: { organizationId: ORG, targetUserId: 9, clearedBy: 7 } }]);
    });

    it('targetUserId is deliberately NOT forced or coerced by the dispatcher — the raw wire value reaches clearShift, which owns the coercion', async () => {
        h.user = { ...OFFICER };
        await dispatch('admin:clear_duty', { targetUserId: '9' });
        expect(h.dbCalls).toEqual([{ fn: 'clearShift', input: { organizationId: ORG, targetUserId: '9', clearedBy: 7 } }]);
        expect(services.ACTOR_ID_FIELDS).not.toContain('targetUserId');
    });

    it('the seeded Dispatcher tier holds the gate', async () => {
        const { DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
        expect(DISPATCHER_DEFAULT_PERMS).toContain(fullPermissionMap['admin:clear_duty']);
    });

    it('is refused without request:dispatch — holding user:toggle_duty is not enough', async () => {
        h.user = { ...MEMBER };
        const res = await dispatch('admin:clear_duty', { targetUserId: 9 });
        expect(res.statusCode).toBe(403);
        expect(h.audits.filter(a => a.event === 'authz.permission_denied')).toHaveLength(1);
        expect(h.audits[0]).toMatchObject({ actorUserId: 6, action: 'admin:clear_duty', requiredPerm: 'request:dispatch' });
        expect(h.dbCalls).toEqual([]);
    });

    it('a Client cannot clear anyone (admin: is a protected prefix; no permission, no bypass)', async () => {
        h.user = { ...CLIENT };
        const res = await dispatch('admin:clear_duty', { targetUserId: 9 });
        expect(res.statusCode).toBe(403);
        expect(h.dbCalls).toEqual([]);
    });

    it('a db refusal (SecurityDenial from the in-org assert) surfaces as its audit event, not a 200', async () => {
        h.user = { ...OFFICER };
        const { SecurityDenial } = await import('../lib/errors');
        const db = await import('../lib/db');
        vi.mocked(db.clearShift).mockRejectedValueOnce(new SecurityDenial('User not found.', { auditEvent: 'authz.cross_org.denied', fields: { targetUserId: 9 } }));
        const res = await dispatch('admin:clear_duty', { targetUserId: 9 });
        expect(res.statusCode).not.toBe(200);
        const rec = h.audits.filter(a => a.event === 'authz.cross_org.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({ actorUserId: 7, action: 'admin:clear_duty', organizationId: ORG, targetUserId: 9 });
    });
});

// -----------------------------------------------------------------------------
// The mode flip
// -----------------------------------------------------------------------------
describe('admin:update_branding_config re-derives the legacy flag exactly when the blob carries dutyMode', () => {
    it('a blob with dutyMode writes the config, then reconciles the flags for the FORCED org, in that order', async () => {
        h.user = { ...ADMIN };
        const res = await dispatch('admin:update_branding_config', { dutyMode: 'off', name: 'ORG', organizationId: 'org-evil' });
        expect(res.statusCode).toBe(200);
        expect(h.dbCalls.map(c => c.fn)).toEqual(['updateBrandingConfig', 'reconcileDutyMode']);
        expect(h.dbCalls[0].input).toMatchObject({ organizationId: ORG, config: { dutyMode: 'off', name: 'ORG' } });
        // the actor plumbing the dispatcher injects never reaches the blob
        expect(Object.keys((h.dbCalls[0].input as { config: Record<string, unknown> }).config)).not.toEqual(expect.arrayContaining(['userId', 'user', 'organizationId']));
        expect(h.dbCalls[1].input).toBe(ORG);
    });

    it('a blob without dutyMode (any other branding edit) does NOT touch the flags', async () => {
        h.user = { ...ADMIN };
        const res = await dispatch('admin:update_branding_config', { name: 'ORG', dutyTimeoutMinutes: 45 });
        expect(res.statusCode).toBe(200);
        expect(h.dbCalls.map(c => c.fn)).toEqual(['updateBrandingConfig']);
    });

    it('the reconcile is not reachable without the branding permission', async () => {
        h.user = { ...OFFICER };
        const res = await dispatch('admin:update_branding_config', { dutyMode: 'off' });
        expect(res.statusCode).toBe(403);
        expect(h.dbCalls).toEqual([]);
    });
});
