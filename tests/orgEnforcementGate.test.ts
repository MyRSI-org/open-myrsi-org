import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Org enforcement — the dispatcher's suspend + post-grace lock gate
// =============================================================================
// The dispatcher (api/services.ts) executes against a lib/db mock whose
// getOrgEnforcement returns whatever the case sets; every assertion is on the
// status, body and audit records the dispatcher actually produces, and on
// whether the action handler ran. Modelled on tests/orgBanEnforcement.test.ts —
// the gate sits directly below the ban gate and inherits its placement rules.
//
// Every pin below was PROVEN RED by mutating the production code in memory and
// restoring it from a byte-checked backup (never git checkout):
//
//   * suspend refusal, its audit record, and "auth:* / user:logout pass while
//     user:heartbeat does not"            -> `const suspended = false && …`
//     (dropping the suspended branch)     -> 3 tests red
//   * lock refusal + audit                -> `if (false && enforcement.locked …`
//                                         -> 4 tests red (incl. update_user {name})
//   * update_user predicate widened       -> gains 'name'
//                                         -> "a name edit is refused" red
//   * fail-closed 503, never a lock       -> catch branch returns 200 { ok }
//                                         -> both "cannot be read" tests red
//   * the lock rule itself (evaluateOrgLock, lib/db/organizations.ts)
//                                         -> `memberCount <= memberLimit` became `<`
//                                         -> "exactly at cap is not locked" red

const h = vi.hoisted(() => {
    const state = {
        ctx: null as any,
        decoded: { userId: 5 } as any,
        user: null as any,
        enforcement: null as any,
        enforcementThrows: false,
        audits: [] as any[],
        calls: { create: 0, logout: 0, heartbeat: 0, demote: 0, update_user: 0, callback: 0, my_notice: 0, appeal: 0, sync_roles: 0, duty_start: 0, duty_end: 0, clear_duty: 0, ack_release: 0, record_departure: 0, update_profile: 0 },
        // --- the table-aware fake behind the REAL getOrgEnforcement (second half) ---
        /** organizations row the enforcement read resolves to (null = no row). */
        orgRow: null as null | Record<string, unknown>,
        /** Postgrest error the enforcement read resolves with. */
        orgError: null as null | { code: string; message: string },
        /** pricing_tiers row getTierLimits resolves to. */
        tierRow: { min_members: 1, max_members: 20 } as Record<string, unknown> | null,
        /** Every builder call on organizations, in order. */
        orgChain: [] as Array<{ method: string; args: unknown[] }>,
        orgReads: 0,
        /** The payload `user:ack_release` last ran with. */
        lastAck: null as null | Record<string, unknown>,
        /** The plain reads that ran (operation details, its alert, hulls and awards, a unit's feed). */
        reads: [] as string[],
    };
    function makeBuilder(table: string) {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'is', 'or', 'order', 'limit', 'single', 'maybeSingle', 'neq', 'not']) {
            b[m] = (...args: unknown[]) => {
                if (table === 'organizations') state.orgChain.push({ method: m, args });
                return b;
            };
        }
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
            let out: unknown;
            if (table === 'organizations') {
                state.orgReads++;
                out = state.orgError ? { data: null, error: state.orgError } : { data: state.orgRow, error: null };
            } else if (table === 'pricing_tiers') {
                out = { data: state.tierRow, error: state.tierRow ? null : { code: 'PGRST116', message: 'no rows' } };
            } else {
                out = { data: null, error: null };
            }
            return Promise.resolve(out).then(onF, onR);
        };
        return b;
    }
    // The builders close over `state`, so hand back that SAME object (no spread —
    // a copy would leave the cases writing h.orgRow to an object the fake never reads).
    return Object.assign(state, { fakeSupabase: { from: (t: string) => makeBuilder(t) } });
});

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
// The dispatcher half mocks the `lib/db` BARREL; the read half below exercises the
// REAL lib/db/organizations.getOrgEnforcement, so only the Supabase client under it
// is faked (the real cache module stays, because the TTL behaviour is what's pinned).
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return { ...actual, supabase: h.fakeSupabase };
});
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => {
        if (h.enforcementThrows) throw new Error('db down');
        return h.enforcement;
    },
}));
vi.mock('../api/actions/requests', () => ({
    requestActions: { 'request:create': async () => { h.calls.create++; return { ok: true }; } },
}));
vi.mock('../api/actions/user', () => ({
    userActions: {
        'user:logout': async () => { h.calls.logout++; return { ok: true }; },
        'user:heartbeat': async () => { h.calls.heartbeat++; return { ok: true }; },
        'user:sync_roles': async () => { h.calls.sync_roles++; return { ok: true }; },
        // The release ack — the member's OWN row, nothing that adds or promotes anyone.
        'user:ack_release': async (p: Record<string, unknown>) => { h.calls.ack_release++; h.lastAck = p; return { acked: true, version: '16.0' }; },
        'unit:get_feed': async () => { h.reads.push('unit:get_feed'); return []; },
    },
}));
// The operation reads a locked org's members open from a link (each runs and writes nothing: tests/lockExemptReads.test.ts).
vi.mock('../api/actions/operations', () => ({
    operationActions: Object.fromEntries(['operation:get_details', 'operation:get_alert', 'operation:get_participant_ships', 'operation:get_awards', 'operation:update']
        .map((a) => [a, async () => { h.reads.push(a); return null; }])),
}));
vi.mock('../api/actions/admin', () => ({
    adminActions: {
        'admin:bulk_demote_to_client': async () => { h.calls.demote++; return { ok: true }; },
        'admin:update_user': async () => { h.calls.update_user++; return { ok: true }; },
        'admin:clear_duty': async () => { h.calls.clear_duty++; return null; },
    },
}));
// The member's own shift moved from `user:` (prefix-exempt) to the protected
// `duty:` namespace. The lock must still let a member go on and off — a plan-locked
// org keeps its roster — so the three are named in LOCK_EXEMPT_ACTIONS; the
// officer's clear acts on somebody else and is not.
vi.mock('../api/actions/duty', () => ({
    dutyActions: {
        'duty:start': async () => { h.calls.duty_start++; return { id: 's-1' }; },
        'duty:top_up': async () => { h.calls.duty_start++; return { id: 's-1' }; },
        'duty:end': async () => { h.calls.duty_end++; return true; },
    },
}));
// Recording a departure is the second way back under the member cap (it moves the member to the Client role and
// adds nobody), so it is named in LOCK_EXEMPT_ACTIONS; every other personnel: write stays refused.
vi.mock('../api/actions/personnel', () => ({
    personnelActions: {
        'personnel:record_departure': async () => { h.calls.record_departure++; return { memberId: 6 }; },
        'personnel:update_profile': async () => { h.calls.update_profile++; return {}; },
    },
}));
vi.mock('../api/actions/bans', () => ({
    banActions: {
        'ban:my_notice': async () => { h.calls.my_notice++; return null; },
        'ban:submit_appeal': async () => { h.calls.appeal++; return { ok: true }; },
    },
}));
/** The payloads Our face's save ran with. */
const faceSaves = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../api/actions/alliances', () => ({
    allianceActions: {
        'alliance:update_profile': async (p: Record<string, unknown>) => { faceSaves.push(p); return { firstSave: false, listed: false, steppedDownPublic: true }; },
    },
}));
vi.mock('../api/actions/auth', () => ({
    authActions: {
        // auth:discord_callback is a PUBLIC action and short-circuits the gate by
        // construction; an authenticated `auth:`-prefixed action is what the exemption
        // list is actually for, so the fixture registers one to prove the prefix hole.
        'auth:discord_callback': async () => { h.calls.callback++; return { ok: true }; },
        'auth:refresh_session': async () => { h.calls.callback++; return { ok: true }; },
        'org:claim': async () => { h.calls.callback++; return { ok: true }; },
    },
}));

const services = await import('../api/services');
const handler = services.default;
const { isLockExemptAction, isSuspendExemptAction, LOCK_REFUSED_ACTIONS } = services;
const { evaluateOrgLock, getOrgEnforcement, invalidateOrgEnforcementCache, ORG_ENFORCEMENT_TTL_MS, evaluateOverCapGrace, GRACE_DAYS } = await import('../lib/db/organizations');
const { cache } = await import('../lib/cache');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-uid', slug: 'org' };
const MEMBER = {
    id: 5, auth_user_id: 'member-auth', organizationId: ORG, roleId: 4,
    permissions: ['request:create', 'admin:user:update', 'admin:user:update_role', 'user:toggle_duty', 'personnel:record_departure'], role: 'Admin', discordId: '123456789', tokensValidFrom: null,
};
const CLEAR = { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null };
const SUSPENDED = { ...CLEAR, suspended: true, suspendedAt: '2026-09-10T00:00:00.000Z' };
const LOCKED = { ...CLEAR, memberCount: 25, memberLimit: 20, locked: true, lockedSince: '2026-09-01T00:00:00.000Z', graceUntil: '2026-09-01T00:00:00.000Z' };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
const req = (action: string, payload: any = {}) =>
    ({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any);

async function dispatch(action: string, payload: any = {}) {
    const res = mockRes();
    await handler(req(action, payload), res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...MEMBER };
    h.enforcement = { ...CLEAR };
    h.enforcementThrows = false;
    h.audits = [];
    h.lastAck = null;
    h.reads = [];
    h.calls = { create: 0, logout: 0, heartbeat: 0, demote: 0, update_user: 0, callback: 0, my_notice: 0, appeal: 0, sync_roles: 0, duty_start: 0, duty_end: 0, clear_duty: 0, ack_release: 0, record_departure: 0, update_profile: 0 };
});

describe('SUSPENDED org — full stop', () => {
    it('refuses request:create with 403 ORG_SUSPENDED, a generic message, and the action never runs', async () => {
        h.enforcement = { ...SUSPENDED };
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({ success: false, code: 'ORG_SUSPENDED' });
        expect(typeof res.body.message).toBe('string');
        // NEVER the reason: that is owner-only portal data.
        expect(res.body).not.toHaveProperty('reason');
        expect(res.body).not.toHaveProperty('suspensionReason');
        expect(res.body.force_logout).toBeUndefined();
        expect(h.calls.create).toBe(0);
    });

    it('emits exactly one audit record carrying only ids', async () => {
        h.enforcement = { ...SUSPENDED };
        await dispatch('request:create', { serviceType: 'Medical' });
        const rec = h.audits.filter(a => a.event === 'authz.org_suspended.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0].organizationId).toBe(ORG);
        expect(rec[0].actorUserId).toBe(5);
        expect(rec[0].action).toBe('request:create');
        expect(JSON.stringify(rec[0])).not.toContain('123456789');
    });

    it('lets an authenticated auth:* action and user:logout through', async () => {
        h.enforcement = { ...SUSPENDED };
        const a = await dispatch('auth:refresh_session');
        expect(a.statusCode).toBe(200);
        expect(h.calls.callback).toBe(1);
        const b = await dispatch('user:logout');
        expect(b.statusCode).toBe(200);
        expect(h.calls.logout).toBe(1);
        expect(h.audits.filter(a => a.event === 'authz.org_suspended.denied')).toHaveLength(0);
    });

    it('the public auth:discord_callback path never reaches the gate at all', async () => {
        h.enforcement = { ...SUSPENDED };
        // A PUBLIC action carries no session; the nonce check runs first and refuses
        // an unbound callback. What matters here: the answer is NOT ORG_SUSPENDED.
        const res = await dispatch('auth:discord_callback', { code: 'x' });
        expect(res.body?.code).not.toBe('ORG_SUSPENDED');
    });

    // The release ack is self-service, and nothing self-service beyond logout survives a
    // suspension — the org's members have nothing to read the release in.
    it('refuses user:ack_release — the release ack is not a suspension exemption', async () => {
        h.enforcement = { ...SUSPENDED };
        const res = await dispatch('user:ack_release', { version: '16.0' });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_SUSPENDED');
        expect(h.calls.ack_release).toBe(0);
    });

    it('refuses user:heartbeat — nothing self-service beyond logout survives a suspension', async () => {
        h.enforcement = { ...SUSPENDED };
        const res = await dispatch('user:heartbeat');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_SUSPENDED');
        expect(h.calls.heartbeat).toBe(0);
    });

    it('refuses duty:start too — a suspended org has no roster to keep (the lock exemption is not a suspension one)', async () => {
        h.enforcement = { ...SUSPENDED };
        const res = await dispatch('duty:start', {});
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_SUSPENDED');
        expect(h.calls.duty_start).toBe(0);
    });

    it('refuses the lock-exempt tools too — a suspended org is not merely locked', async () => {
        h.enforcement = { ...SUSPENDED };
        const res = await dispatch('admin:bulk_demote_to_client', { targetUserIds: [6] });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_SUSPENDED');
        expect(h.calls.demote).toBe(0);
    });

    it('honours ctx.suspended (the context resolver) even when the fresh read says clear', async () => {
        h.ctx = { ...TENANT, suspended: true };
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_SUSPENDED');
    });

    it('wins over the lock: a suspended AND locked org answers ORG_SUSPENDED', async () => {
        h.enforcement = { ...LOCKED, suspended: true, suspendedAt: '2026-09-10T00:00:00.000Z' };
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.body.code).toBe('ORG_SUSPENDED');
    });

    it('is enforced from a non-tenant host through the caller\'s home org', async () => {
        h.ctx = { type: 'LANDING' };
        h.enforcement = { ...SUSPENDED };
        const res = await dispatch('user:heartbeat');
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_SUSPENDED');
        expect(h.calls.heartbeat).toBe(0);
    });
});

describe('LOCKED org — read-only', () => {
    it('refuses request:create with 403 ORG_LOCKED + graceEndedAt, and the action never runs', async () => {
        h.enforcement = { ...LOCKED };
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({ success: false, code: 'ORG_LOCKED', graceEndedAt: '2026-09-01T00:00:00.000Z' });
        expect(h.calls.create).toBe(0);
        const rec = h.audits.filter(a => a.event === 'authz.org_locked.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({ organizationId: ORG, actorUserId: 5, action: 'request:create' });
    });

    it('lets user:heartbeat, admin:bulk_demote_to_client and the ban-notice pair through', async () => {
        h.enforcement = { ...LOCKED };
        expect((await dispatch('user:heartbeat')).statusCode).toBe(200);
        expect(h.calls.heartbeat).toBe(1);
        expect((await dispatch('admin:bulk_demote_to_client', { targetUserIds: [6] })).statusCode).toBe(200);
        expect(h.calls.demote).toBe(1);
        for (const action of ['ban:my_notice', 'ban:submit_appeal']) {
            const res = await dispatch(action, { statement: 'x' });
            expect(res.body?.code, `${action} must not be refused as ORG_LOCKED`).not.toBe('ORG_LOCKED');
        }
        expect(h.audits.filter(a => a.event === 'authz.org_locked.denied')).toHaveLength(0);
    });

    it('refuses admin:update_user in every shape — a bare role change is a promotion as readily as a demotion', async () => {
        h.enforcement = { ...LOCKED };
        for (const payload of [{ targetUserId: 6, roleId: 1 }, { targetUserId: 6, name: 'Renamed' }, { targetUserId: 6, roleId: 1, userId: 999, user: { id: 999 } }]) {
            const res = await dispatch('admin:update_user', payload);
            expect(res.statusCode).toBe(403);
            expect(res.body.code).toBe('ORG_LOCKED');
        }
        expect(h.calls.update_user).toBe(0);
    });

    // Mutation proven red: drop 'user:sync_roles' from LOCK_REFUSED_ACTIONS — the
    // user:* prefix then waves it through and the handler runs.
    it('refuses user:sync_roles despite the user:* exemption — a Discord rank mapping can promote the caller', async () => {
        h.enforcement = { ...LOCKED };
        const res = await dispatch('user:sync_roles', {});
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_LOCKED');
        expect(h.calls.sync_roles).toBe(0);
    });

    it('refuses org:claim — the Admin self-promotion path is not a lock exemption', async () => {
        h.enforcement = { ...LOCKED };
        const res = await dispatch('org:claim', { code: 'x' });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_LOCKED');
    });

    // Going on and off duty was lock-exempt through the `user:` prefix; the action
    // moved to the protected `duty:` namespace and the lock must not notice — a
    // plan-locked org keeps its roster (the member's OWN row, nothing that adds one).
    // Mutation proven red: drop the three from LOCK_EXEMPT_ACTIONS — the namespace has
    // no prefix exemption, so the handlers never run.
    it('lets a member go on, top up and off duty — a plan-locked org keeps its roster', async () => {
        h.enforcement = { ...LOCKED };
        for (const action of ['duty:start', 'duty:top_up', 'duty:end']) {
            const res = await dispatch(action, {});
            expect(res.statusCode, `${action} must not be refused as ORG_LOCKED`).toBe(200);
        }
        expect(h.calls.duty_start).toBe(2);
        expect(h.calls.duty_end).toBe(1);
        expect(h.audits.filter(a => a.event === 'authz.org_locked.denied')).toHaveLength(0);
    });

    // A lock stops changes, not looking. The plain reads run; a write on the same operation is still refused.
    it('lets the plain reads through: an operation opened from a link, its alert, hulls and awards, and a unit feed', async () => {
        h.enforcement = { ...LOCKED };
        h.user = { ...MEMBER, permissions: [...MEMBER.permissions, 'operations:view', 'operations:manage', 'admin:award:commendation', 'user:view:roster'] };
        const reads = ['operation:get_details', 'operation:get_alert', 'operation:get_participant_ships', 'operation:get_awards', 'unit:get_feed'];
        for (const action of reads) {
            const res = await dispatch(action, { operationId: '11111111-1111-4111-8111-111111111111', alertId: 'a', unitId: 3 });
            expect(res.statusCode, `${action} must not be refused as ORG_LOCKED`).toBe(200);
        }
        expect(h.reads).toEqual(reads);
        const write = await dispatch('operation:update', { operationId: '11111111-1111-4111-8111-111111111111', updates: { name: 'x' } });
        expect(write.body?.code).toBe('ORG_LOCKED');
        expect(h.reads).toEqual(reads);
    });

    // departureLockExempt. Mutation proven red: drop 'personnel:record_departure' from LOCK_EXEMPT_ACTIONS and the
    // handler never runs (the namespace has no prefix exemption).
    it('lets an over-cap org record a departure, and refuses every other personnel: write', async () => {
        h.enforcement = { ...LOCKED };
        const ok = await dispatch('personnel:record_departure', { memberId: 6 });
        expect(ok.statusCode).toBe(200);
        expect(h.calls.record_departure).toBe(1);
        const refused = await dispatch('personnel:update_profile', { intro: 'x' });
        expect(refused.statusCode).toBe(403);
        expect(refused.body.code).toBe('ORG_LOCKED');
        expect(h.calls.update_profile).toBe(0);
    });

    // The release ack writes the caller's OWN release_seen_version — a plan-locked org's
    // members still read the release. Lock-exempt through the `user:` prefix; the actor is the
    // dispatcher's, whatever the client sent.
    it('lets user:ack_release through a lock, with the dispatcher-forced actor', async () => {
        h.enforcement = { ...LOCKED };
        const res = await dispatch('user:ack_release', { version: '16.0', userId: 999, organizationId: 'org-evil' });
        expect(res.statusCode).toBe(200);
        expect(h.calls.ack_release).toBe(1);
        expect(h.lastAck).toMatchObject({ userId: 5, organizationId: ORG, version: '16.0' });
        expect(h.audits.filter(a => a.event === 'authz.org_locked.denied')).toHaveLength(0);
    });

    it('refuses admin:clear_duty — it acts on somebody else, so it is not self-service', async () => {
        h.enforcement = { ...LOCKED };
        const res = await dispatch('admin:clear_duty', { targetUserId: 6 });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_LOCKED');
        expect(h.calls.clear_duty).toBe(0);
    });

    it('has no owner bypass (users.auth_user_id is never written, so one would be dead code)', async () => {
        h.ctx = { ...TENANT, ownerId: 'owner-auth-uid' };
        h.user = { ...MEMBER, auth_user_id: 'owner-auth-uid' };
        h.enforcement = { ...LOCKED };
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('ORG_LOCKED');
    });
});

describe('fail closed, but never mislabel', () => {
    it('refuses with 503 ENFORCEMENT_CHECK_UNAVAILABLE when the enforcement state cannot be read', async () => {
        h.enforcementThrows = true;
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).toBe(503);
        expect(res.body.code).toBe('ENFORCEMENT_CHECK_UNAVAILABLE');
        expect(h.calls.create).toBe(0);
    });

    it('does not report a read fault as a suspension or a lock', async () => {
        h.enforcementThrows = true;
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).not.toBe(403);
        expect(res.body.code).not.toBe('ORG_SUSPENDED');
        expect(res.body.code).not.toBe('ORG_LOCKED');
        expect(h.audits.filter(a => a.event === 'authz.org_suspended.denied' || a.event === 'authz.org_locked.denied')).toHaveLength(0);
    });

    it('a clear org is untouched', async () => {
        const res = await dispatch('request:create', { serviceType: 'Medical' });
        expect(res.statusCode).toBe(200);
        expect(h.calls.create).toBe(1);
    });
});

describe('the lock rule (evaluateOrgLock) — no cap, under cap, at cap, in grace are NOT locked', () => {
    const NOW = Date.parse('2026-09-12T12:00:00.000Z');
    const PAST = '2026-09-01T00:00:00.000Z';
    const FUTURE = '2026-09-20T00:00:00.000Z';

    it('an uncapped tier (memberLimit null) is never locked', () => {
        expect(evaluateOrgLock({ memberCount: 5000, memberLimit: null, graceUntil: null }, NOW)).toEqual({ locked: false, lockedSince: null });
    });
    it('under cap is not locked', () => {
        expect(evaluateOrgLock({ memberCount: 19, memberLimit: 20, graceUntil: null }, NOW).locked).toBe(false);
    });
    it('exactly at cap is not locked (the rule is strictly over)', () => {
        expect(evaluateOrgLock({ memberCount: 20, memberLimit: 20, graceUntil: null }, NOW).locked).toBe(false);
    });
    it('over cap with a grace window still open is not locked', () => {
        expect(evaluateOrgLock({ memberCount: 21, memberLimit: 20, graceUntil: FUTURE }, NOW)).toEqual({ locked: false, lockedSince: null });
    });
    it('over cap with the grace window past IS locked, since that deadline', () => {
        expect(evaluateOrgLock({ memberCount: 21, memberLimit: 20, graceUntil: PAST }, NOW)).toEqual({ locked: true, lockedSince: PAST });
    });
    it('over cap with no grace window ever set IS locked, with no lockedSince', () => {
        expect(evaluateOrgLock({ memberCount: 21, memberLimit: 20, graceUntil: null }, NOW)).toEqual({ locked: true, lockedSince: null });
    });
    it('a malformed grace timestamp cannot hold a lock open', () => {
        expect(evaluateOrgLock({ memberCount: 21, memberLimit: 20, graceUntil: 'not-a-date' }, NOW).locked).toBe(true);
    });
});

// The READ behind both verdicts, executed for real against the table-aware fake.
// Pins proven red (lib/db/organizations.ts mutated in memory, byte-restored):
//   * select widened to `… , suspension_reason`            -> "explicit columns" red
//   * `if (error) … throw` -> `if (error) return CLEAR`     -> "read error throws" red
//   * `if (!data) throw` removed                           -> "missing row throws" red
//   * `cache.set(cacheKey, result, …)` removed             -> "cached for 15s" red
//   * `suspended: data.suspended_at != null` -> `false`     -> "suspended_at set" red
describe('getOrgEnforcement — the read', () => {
    const ORG_ID = 'org-read-1';
    beforeEach(() => {
        cache.clear();
        h.orgRow = { suspended_at: null, over_cap_grace_until: null, member_count: 10, pricing_tier: 'free' };
        h.orgError = null;
        h.tierRow = { min_members: 1, max_members: 20 };
        h.orgChain = [];
        h.orgReads = 0;
    });

    it('refuses an empty organizationId before touching the DB (org scope fails closed)', async () => {
        await expect(getOrgEnforcement('')).rejects.toThrow(/organizationId is required/);
        expect(h.orgReads).toBe(0);
    });

    it('reads exactly the four columns, scoped to the org id, as a maybeSingle', async () => {
        await getOrgEnforcement(ORG_ID);
        const select = h.orgChain.find(c => c.method === 'select');
        expect(select?.args[0]).toBe('suspended_at, over_cap_grace_until, member_count, pricing_tier');
        expect(h.orgChain.filter(c => c.method === 'eq')).toEqual([{ method: 'eq', args: ['id', ORG_ID] }]);
        expect(h.orgChain.some(c => c.method === 'maybeSingle')).toBe(true);
        // NEVER the reason: it is owner-only portal data.
        expect(String(select?.args[0])).not.toContain('suspension_reason');
    });

    it('a clear org: not suspended, not locked, with the tier cap and count reported', async () => {
        const out = await getOrgEnforcement(ORG_ID);
        expect(out).toEqual({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null });
    });

    it('suspended_at set → suspended, with the instant echoed', async () => {
        h.orgRow = { ...h.orgRow, suspended_at: '2026-09-10T00:00:00.000Z' };
        const out = await getOrgEnforcement(ORG_ID);
        expect(out.suspended).toBe(true);
        expect(out.suspendedAt).toBe('2026-09-10T00:00:00.000Z');
    });

    it('over cap with the grace window past → locked since that deadline', async () => {
        h.orgRow = { ...h.orgRow, member_count: 25, over_cap_grace_until: '2026-09-01T00:00:00.000Z' };
        const out = await getOrgEnforcement(ORG_ID);
        expect(out).toMatchObject({ locked: true, lockedSince: '2026-09-01T00:00:00.000Z', memberCount: 25, memberLimit: 20 });
    });

    it('over cap on an uncapped tier is not locked', async () => {
        h.orgRow = { ...h.orgRow, member_count: 9000, pricing_tier: 'enterprise' };
        h.tierRow = { min_members: 3001, max_members: null };
        const out = await getOrgEnforcement(ORG_ID);
        expect(out.locked).toBe(false);
        expect(out.memberLimit).toBeNull();
    });

    it('a read error THROWS (the dispatcher turns it into 503) and the thrown message is generic', async () => {
        h.orgError = { code: '42703', message: 'column organizations.suspended_at does not exist' };
        await expect(getOrgEnforcement(ORG_ID)).rejects.toThrow(/read failed/);
        await expect(getOrgEnforcement(ORG_ID)).rejects.not.toThrow(/does not exist/);
    });

    it('a missing row THROWS rather than resolving to "unenforced"', async () => {
        h.orgRow = null;
        await expect(getOrgEnforcement(ORG_ID)).rejects.toThrow(/not found/);
    });

    it('is cached for 15s per org; invalidateOrgEnforcementCache forces the next call to re-read', async () => {
        expect(ORG_ENFORCEMENT_TTL_MS).toBe(15_000);
        await getOrgEnforcement(ORG_ID);
        await getOrgEnforcement(ORG_ID);
        expect(h.orgReads).toBe(1);
        // A different org is a different key.
        await getOrgEnforcement('org-read-2');
        expect(h.orgReads).toBe(2);
        invalidateOrgEnforcementCache(ORG_ID);
        await getOrgEnforcement(ORG_ID);
        expect(h.orgReads).toBe(3);
    });

    it('a failed read is NOT cached — the next call retries', async () => {
        h.orgError = { code: '57014', message: 'canceling statement' };
        await expect(getOrgEnforcement(ORG_ID)).rejects.toThrow();
        h.orgError = null;
        await expect(getOrgEnforcement(ORG_ID)).resolves.toMatchObject({ suspended: false });
        expect(h.orgReads).toBe(2);
    });

    // Mutation proven red: swap getTierCapStrict for getTierLimits in getOrgEnforcement —
    // the fallback ladder then answers { max: 20 } for the missing tier and this org
    // (25 members, no grace) resolves LOCKED instead of throwing.
    it('a tier that has no active pricing row THROWS (503), it is never a 20-seat cap and a lock', async () => {
        h.orgRow = { ...h.orgRow, member_count: 25, pricing_tier: 'retired-tier' };
        h.tierRow = null;
        // The fake answers a missing row the way .single() does (an error); a real maybeSingle
        // answers data null. Both must THROW — neither may resolve to a cap.
        await expect(getOrgEnforcement(ORG_ID)).rejects.toThrow(/tier (read failed|not found)/);
    });
});

describe('evaluateOverCapGrace — an expired window stays expired', () => {
    const ORG_ID = 'org-grace-1';
    const PAST = '2026-09-01T00:00:00.000Z';
    beforeEach(() => {
        cache.clear();
        h.orgError = null;
        h.tierRow = { min_members: 1, max_members: 20 };
        h.orgChain = [];
    });

    // Mutation proven red: restore the old `existing && new Date(existing) > new Date()`
    // condition — the expired deadline is then replaced by a fresh 14-day window.
    it('over cap with an EXPIRED grace keeps the expired deadline (no fresh 14 days)', async () => {
        h.orgRow = { over_cap_grace_until: PAST };
        const out = await evaluateOverCapGrace(ORG_ID, 'free', 25);
        expect(out).toEqual({ graceUntil: PAST, overCap: true });
    });

    it('over cap with a RUNNING grace keeps that deadline', async () => {
        const future = new Date(Date.now() + 3 * 86400_000).toISOString();
        h.orgRow = { over_cap_grace_until: future };
        const out = await evaluateOverCapGrace(ORG_ID, 'free', 25);
        expect(out).toEqual({ graceUntil: future, overCap: true });
    });

    it('over cap with NO clock on the row issues a fresh window of GRACE_DAYS', async () => {
        h.orgRow = { over_cap_grace_until: null };
        const before = Date.now();
        const out = await evaluateOverCapGrace(ORG_ID, 'free', 25);
        expect(out.overCap).toBe(true);
        const ms = Date.parse(out.graceUntil as string) - before;
        expect(ms).toBeGreaterThan((GRACE_DAYS - 1) * 86400_000);
        expect(ms).toBeLessThanOrEqual(GRACE_DAYS * 86400_000 + 1000);
    });

    it('at or under cap clears the clock, expired or not', async () => {
        h.orgRow = { over_cap_grace_until: PAST };
        expect(await evaluateOverCapGrace(ORG_ID, 'free', 20)).toEqual({ graceUntil: null, overCap: false });
    });

    it('an unparseable stored deadline is treated as absent (a corrupt row cannot hold a state open)', async () => {
        h.orgRow = { over_cap_grace_until: 'not-a-date' };
        const out = await evaluateOverCapGrace(ORG_ID, 'free', 25);
        expect(out.overCap).toBe(true);
        expect(Number.isFinite(Date.parse(out.graceUntil as string))).toBe(true);
        expect(out.graceUntil).not.toBe('not-a-date');
    });
});

describe('the exemption predicates', () => {
    it('isSuspendExemptAction: auth:* and user:logout only', () => {
        expect(isSuspendExemptAction('auth:refresh_session')).toBe(true);
        expect(isSuspendExemptAction('user:logout')).toBe(true);
        expect(isSuspendExemptAction('user:heartbeat')).toBe(false);
        expect(isSuspendExemptAction('ban:my_notice')).toBe(false);
        expect(isSuspendExemptAction('admin:bulk_demote_to_client')).toBe(false);
    });

    it('isLockExemptAction; and nothing that can add a member', () => {
        expect(LOCK_REFUSED_ACTIONS).toEqual(['user:sync_roles']);
        expect(isLockExemptAction('user:delete_self', {})).toBe(true);
        expect(isLockExemptAction('user:heartbeat', {})).toBe(true);
        expect(isLockExemptAction('user:sync_roles', {})).toBe(false);
        expect(isLockExemptAction('auth:anything', {})).toBe(true);
        expect(isLockExemptAction('ban:submit_appeal', {})).toBe(true);
        expect(isLockExemptAction('admin:bulk_demote_to_client', {})).toBe(true);
        expect(isLockExemptAction('admin:update_user', { targetUserId: 6, roleId: 1 })).toBe(false);
        expect(isLockExemptAction('admin:update_user', { targetUserId: 6, name: 'x' })).toBe(false);
        expect(isLockExemptAction('admin:update_user_clearance', { targetUserId: 6, roleId: 1 })).toBe(false);
        expect(isLockExemptAction('org:claim', {})).toBe(false);
        expect(isLockExemptAction('request:create', {})).toBe(false);
        // The member's own shift (was user:toggle_duty, prefix-exempt) — exempt by name
        // now that it sits under `duty:`; the officer's clear is not.
        expect(isLockExemptAction('duty:start', {})).toBe(true);
        expect(isLockExemptAction('duty:top_up', {})).toBe(true);
        expect(isLockExemptAction('duty:end', {})).toBe(true);
        expect(isLockExemptAction('admin:clear_duty', { targetUserId: 6 })).toBe(false);
        // The namespace itself is NOT prefix-exempt: a future duty:* action that acts on
        // another member must opt in by name, never inherit the hole.
        expect(isLockExemptAction('duty:anything_else', {})).toBe(false);
    });

    it('isSuspendExemptAction: the duty exemptions are lock-only', () => {
        expect(isSuspendExemptAction('duty:start')).toBe(false);
        expect(isSuspendExemptAction('duty:end')).toBe(false);
    });

    it('user:ack_release: lock-exempt, not suspend-exempt', () => {
        expect(isLockExemptAction('user:ack_release', {})).toBe(true);
        expect(isSuspendExemptAction('user:ack_release')).toBe(false);
    });
});
