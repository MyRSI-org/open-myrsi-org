import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: every kind is gated as the read it mirrors, from the same maps, and `week:read` sits on the dispatcher's
// lists as the plan names them.
//   - the action: user:manage:self, under `week:` (protected, Client-denied), lock-exempt, under no module switch;
//   - through the REAL dispatcher: a Client by role id refused with nothing read whatever its role holds, an unplaced Client
//     role refused, no portal or landing context reaches it, the lock leaves it working, any member session may call it, the
//     org and the viewer are the session's; the payload refused in words; the rate (60 a minute) in words with one audit;
//   - kinds.ts and the registry agree; every optional module has a kind or a WEEK_UNCOVERED line with its reason;
//   - the run's gate order (the real runWeek): no permission absent, off ABSENT, a switch unread `failed`, a Client
//     refused, an unplaced Client role the whole call 503 in words; each registered kind's parts equal its mirror's
//     maps.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    locked: false,
    unplaced: false,
    audits: [] as any[],
    runs: [] as any[],
    switches: {} as Record<string, boolean | null>,
    realRun: false,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => h.unplaced || u?.roleId === 1,
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: h.locked, lockedSince: h.locked ? new Date().toISOString() : null, memberCount: 9, memberLimit: 5, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    REQUEST_SEARCH_COLUMNS: ['id'],
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async (_o: any, u: any) => h.unplaced || u?.roleId === 1,
    placedClientRoleId: async () => (h.unplaced ? null : 1),
    moduleSwitchOf: async (_o: any, key: string) => (key in h.switches ? h.switches[key] : true),
}));
vi.mock('../lib/db/week/run', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/week/run')>();
    return {
        ...actual,
        runWeek: async (input: any) => {
            h.runs.push(input);
            if (h.realRun) return actual.runWeek(input);
            return { zone: input.window.zone, zoneSource: input.zoneSource, from: input.window.from, to: input.window.to, scope: input.scope, unit: null, groups: [] };
        },
    };
});

const services = (await import('../api/services')).default;
const { actions, fullPermissionMap, PROTECTED_PREFIXES, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, isLockExemptAction, perUserActionLimiter, validatePermissionMap } = await import('../api/services');
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { liveGateMaps } = await import('../api/actions/search');
const { weekActions } = await import('../api/actions/week');
const { gateFactsOf } = await import('../lib/db/search/gates');
const { WEEK_ADAPTERS, WEEK_UNCOVERED, registeredWeekKinds } = await import('../lib/db/week/registry');
const { WEEK_KINDS, WEEK_KIND_SPECS, WEEK_READ_KINDS, WEEK_ID_SHAPES, WEEK_WORDS } = await import('../lib/week/kinds');
const { runWeek } = await import('../lib/db/week/run');
const { MODULES } = await import('../lib/modules');
const { weekLimiter, WEEK_READS_PER_MINUTE } = await import('../lib/authRateLimit');
const { RenderableDenial } = await import('../lib/errors');
const { fixtureAdapter, registryOf, rowOf, WINDOW, NOW } = await import('./fixtures/weekWorld');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, roleId: 2, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null, timezone: null });
const client = (permissions: string[]) => ({ id: 5, roleId: 1, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(payload: Record<string, unknown> = { scope: 'mine', week: 0 }) {
    const res = mockRes();
    await services({ method: 'POST', body: { action: 'week:read', payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member(['user:manage:self']);
    h.locked = false;
    h.unplaced = false;
    h.audits = [];
    h.runs = [];
    h.switches = {};
    h.realRun = false;
    perUserActionLimiter._reset();
    weekLimiter._reset();
});

describe("the dispatcher's lists", () => {
    it('week:read is user:manage:self, under week: (protected and Client-denied), lock-exempt, under no module switch', () => {
        expect(fullPermissionMap['week:read']).toBe('user:manage:self');
        expect(typeof actions['week:read']).toBe('function');
        expect(PROTECTED_PREFIXES).toContain('week:');
        expect(CLIENT_DENIED_NAMESPACES).toContain('week:');
        expect(isLockExemptAction('week:read')).toBe(true);
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES).some((ns) => 'week:read'.startsWith(ns))).toBe(false);
        const drift = validatePermissionMap();
        expect(drift.missing.filter((a) => a.startsWith('week:'))).toEqual([]);
        expect(drift.stale.filter((a) => a.startsWith('week:'))).toEqual([]);
    });
});

describe('through the real dispatcher', () => {
    it('a Client is refused by role id, whatever its role holds, audited, and nothing is read', async () => {
        h.user = client(['user:manage:self', 'user:view:roster', 'operations:manage', 'operations:view', 'admin:access']);
        const res = await dispatch();
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.audits.some((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.runs).toEqual([]);
    });

    it('an unplaced Client role refuses everyone, and nothing is read', async () => {
        h.unplaced = true;
        const res = await dispatch();
        expect(res.statusCode).toBe(403);
        expect(h.runs).toEqual([]);
    });

    it("no portal or landing context reaches it; the org and the viewer are the session's, never the payload's", async () => {
        for (const ctx of [{ type: 'PORTAL', organizationId: null }, { type: 'LANDING', organizationId: null }]) {
            h.ctx = ctx;
            expect((await dispatch()).statusCode).toBe(403);
        }
        expect(h.runs).toEqual([]);
        h.ctx = { ...TENANT };
        const res = await dispatch({ scope: 'mine', week: 0, organizationId: 'org-evil', userId: 99 });
        expect(res.statusCode).toBe(200);
        expect(h.runs[0].organizationId).toBe(ORG);
        expect(h.runs[0].viewer.id).toBe(6);
    });

    it('any member session may read its week, and the lock leaves it working', async () => {
        expect((await dispatch()).statusCode).toBe(200);
        h.locked = true;
        expect((await dispatch({ scope: 'org', week: 1 })).statusCode).toBe(200);
        expect(h.runs).toHaveLength(2);
        expect(h.runs[1].scope).toBe('org');
    });

    it.each([
        ['a scope that is none of the three', { scope: 'everyone', week: 0 }],
        ['a week past eight ahead', { scope: 'mine', week: 9 }],
        ['a week past four back', { scope: 'mine', week: -5 }],
        ['a week that is not a whole number', { scope: 'mine', week: 0.5 }],
        ['a zone Intl does not read', { scope: 'mine', week: 0, zone: 'Mars/Olympus' }],
        ['a kind twice', { scope: 'org', week: 0, kinds: ['operation', 'operation'] }],
        ['a kind that is not one', { scope: 'org', week: 0, kinds: ['ledger'] }],
        ['the owed tag outside Mine', { scope: 'org', week: 0, also: ['owed'] }],
        ['the declared week outside Mine', { scope: 'unit', week: 0, also: ['free'] }],
        ['nothing asked', { scope: 'mine', week: 0, kinds: [] }],
        ['a field of no one\'s', { scope: 'mine', week: 0, unitId: 4 }],
    ])('%s is refused in words, and nothing is read', async (_name, payload) => {
        const res = await dispatch(payload);
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe(WEEK_WORDS.payload);
        expect(h.runs).toEqual([]);
    });

    it('the owed tag alone (the relay\'s re-read) is a payload: no kinds, also owed, Mine', async () => {
        expect((await dispatch({ scope: 'mine', week: 0, kinds: [], also: ['owed'] })).statusCode).toBe(200);
        expect(h.runs[0].kinds).toEqual([]);
        expect(h.runs[0].also).toEqual(['owed']);
    });
});

describe('the rate: 60 well-formed calls a minute per org and member', () => {
    const call = (payload: Record<string, unknown>) => weekActions['week:read']({ ...payload, user: member(['user:manage:self']) as never, userId: 6, organizationId: ORG });

    it('the 61st is refused in words, 429, with one record carrying only the org and member ids', async () => {
        expect(WEEK_READS_PER_MINUTE).toBe(60);
        for (let i = 0; i < 60; i++) await call({ scope: 'mine', week: 0 });
        const refused = await call({ scope: 'mine', week: 0 }).then(() => null, (e: unknown) => e);
        expect(refused).toBeInstanceOf(RenderableDenial);
        const d = refused as InstanceType<typeof RenderableDenial>;
        expect(d.message).toBe(WEEK_WORDS.rateLimited);
        expect(d.httpStatus).toBe(429);
        expect(d.clientCode).toBe('WEEK_RATE_LIMITED');
        expect(d.auditEvent).toBe('ratelimit.week.exceeded');
        expect(d.auditFields).toEqual({ organizationId: ORG, userId: 6 });
        expect(h.runs).toHaveLength(60);
    });

    it('a refused payload spends nothing', async () => {
        for (let i = 0; i < 70; i++) await call({ scope: 'nobody', week: 0 }).catch(() => undefined);
        await expect(call({ scope: 'mine', week: 0 })).resolves.toBeTruthy();
    });
});

describe("each kind's facts equal its mirror's maps", () => {
    /** A mirror's facts read straight from the maps. */
    function factsFromTheMaps(mirror: { subset?: string; action?: string; permission?: string }) {
        if (mirror.subset !== undefined) {
            return { permission: SUBSET_REQUIRED_PERMISSION[mirror.subset] ?? null, feature: SUBSET_REQUIRED_FEATURE[mirror.subset] ?? null, clientDenied: SUBSET_DENIED_TO_CLIENTS.includes(mirror.subset) };
        }
        if (mirror.action !== undefined) {
            const a = mirror.action;
            const ns = Object.entries(OPTIONAL_FEATURE_NAMESPACES).find(([p, g]) => a.startsWith(p) && !(g.exempt ?? []).includes(a));
            const perm = fullPermissionMap[a];
            return { permission: perm === 'user:manage:self' ? null : perm, feature: ns ? (ns[1].source === 'government' ? 'government' : ns[1].feature) : null, clientDenied: CLIENT_DENIED_NAMESPACES.some((p) => a.startsWith(p)) };
        }
        return { permission: mirror.permission ?? null, feature: null, clientDenied: false };
    }

    it('every registered kind, each part field by field, its switches its module, and one statement', async () => {
        const maps = await liveGateMaps();
        for (const k of registeredWeekKinds()) {
            const adapter = WEEK_ADAPTERS[k] as never as import('../lib/db/week/registry').WeekAdapter;
            expect(adapter.statements, k).toBe(1);
            expect([...adapter.scopes].sort(), `${k} scopes`).toEqual([...WEEK_KIND_SPECS[k].scopes].sort());
            for (const part of adapter.parts) {
                expect(gateFactsOf(part.mirrors, maps), `${k}.${part.key}`).toEqual(factsFromTheMaps(part.mirrors as never));
                const f = gateFactsOf(part.mirrors, maps).feature;
                if (f !== null) expect(f, `${k}.${part.key} switch`).toBe(WEEK_KIND_SPECS[k].module);
            }
        }
    });
});

describe('kinds.ts and the registry agree', () => {
    it('every kind has its registry line; the read kinds are exactly the registered ones, each with an id shape', () => {
        expect(Object.keys(WEEK_ADAPTERS).sort()).toEqual([...WEEK_KINDS].sort());
        expect(WEEK_KINDS).toHaveLength(12);
        expect(registeredWeekKinds().sort()).toEqual([...WEEK_READ_KINDS].sort());
        expect(Object.keys(WEEK_ID_SHAPES).sort()).toEqual([...WEEK_READ_KINDS].sort());
        // My unit asks the three unit kinds only; the shift is Mine's alone.
        expect(WEEK_KINDS.filter((k) => WEEK_KIND_SPECS[k].scopes.includes('unit'))).toEqual(['operation', 'event', 'watch']);
        expect(WEEK_KIND_SPECS.shift.scopes).toEqual(['mine']);
    });

    it('every optional module has a kind or a line in WEEK_UNCOVERED, and every line says why, with no em dash', () => {
        const covered = new Set([
            ...WEEK_KINDS.map((k) => WEEK_KIND_SPECS[k].module).filter((m): m is string => m !== null),
            ...WEEK_UNCOVERED.flatMap((l) => l.modules ?? []),
        ]);
        expect(MODULES.map((m) => m.key).filter((key) => !covered.has(key))).toEqual([]);
        for (const line of WEEK_UNCOVERED) {
            expect(line.reason.length, line.what).toBeGreaterThan(10);
            expect(`${line.what} ${line.reason}`, line.what).not.toMatch(/—/);
        }
    });
});

describe("the run's gate order (the real runWeek, one fixture kind)", () => {
    beforeEach(() => { h.realRun = true; });
    const run = async (viewer: any, adapter: ReturnType<typeof fixtureAdapter>, scope: 'mine' | 'unit' | 'org' = 'org') => runWeek({
        organizationId: ORG, viewer, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also: [], maps: await liveGateMaps(),
        nowMs: NOW, adapters: registryOf({ operation: adapter }),
    });
    const opsAdapter = () => fixtureAdapter('operation', {
        parts: [{ key: 'board', mirrors: { subset: 'operations' }, scopes: ['mine', 'unit', 'org'] }],
        rows: () => [rowOf('operation', 'a', '2026-11-24T20:00:00.000Z')],
    });

    it('the control: held and on, the kind is read and answers', async () => {
        const a = opsAdapter();
        const answer = await run(member(['user:manage:self', 'operations:view']), a);
        expect(answer.groups).toEqual([{ kind: 'operation', state: 'server', rows: [expect.objectContaining({ id: 'a' })], more: false }]);
        expect(a.calls).toHaveLength(1);
    });

    it('without the mirror\'s permission the kind is absent and nothing is read', async () => {
        const a = opsAdapter();
        expect((await run(member(['user:manage:self']), a)).groups).toEqual([]);
        expect(a.calls).toEqual([]);
    });

    it('switched off is ABSENT, not "off", and nothing is read', async () => {
        h.switches = { operations: false };
        const a = opsAdapter();
        expect((await run(member(['user:manage:self', 'operations:view']), a)).groups).toEqual([]);
        expect(a.calls).toEqual([]);
    });

    it('a switch that could not be read is failed, never an empty group, and nothing is read', async () => {
        h.switches = { operations: null };
        const a = opsAdapter();
        expect((await run(member(['user:manage:self', 'operations:view']), a)).groups).toEqual([{ kind: 'operation', state: 'failed', rows: [], more: false }]);
        expect(a.calls).toEqual([]);
    });

    it('a Client by role id is refused, whatever it holds, and nothing is read', async () => {
        const a = opsAdapter();
        await expect(run(client(['user:manage:self', 'operations:view', 'operations:manage']), a)).rejects.toMatchObject({ httpStatus: 403 });
        expect(a.calls).toEqual([]);
    });

    it('an unplaced Client role fails the whole call in words (503), never an empty answer', async () => {
        h.unplaced = true;
        const a = opsAdapter();
        await expect(run(member(['user:manage:self', 'operations:view']), a)).rejects.toMatchObject({ httpStatus: 503, clientCode: 'WEEK_UNREADABLE', message: WEEK_WORDS.unreadable });
        expect(a.calls).toEqual([]);
    });

    it('a part answering only in other scopes leaves the kind absent in this one', async () => {
        const a = fixtureAdapter('operation', { parts: [{ key: 'org', mirrors: { permission: 'operations:view' }, scopes: ['org'] }] });
        expect((await run(member(['user:manage:self', 'operations:view']), a, 'mine')).groups).toEqual([]);
        expect(a.calls).toEqual([]);
    });

    it('an "else" part is read only when no earlier part is held, and a held part that failed its switch makes the kind partial', async () => {
        const parts = [
            { key: 'all', mirrors: { permission: 'hr:recruiter' }, scopes: ['org'] as const },
            { key: 'open', mirrors: { permission: 'operations:view' }, otherwise: true as const, scopes: ['org'] as const },
        ];
        const a = fixtureAdapter('operation', { parts });
        await run(member(['user:manage:self', 'operations:view']), a);
        expect(a.calls[0].parts).toEqual(['open']);
        const b = fixtureAdapter('operation', { parts });
        await run(member(['user:manage:self', 'operations:view', 'hr:recruiter']), b);
        expect(b.calls[0].parts).toEqual(['all']);
        h.switches = { operations: null };
        const c = fixtureAdapter('operation', {
            parts: [{ key: 'board', mirrors: { subset: 'operations' }, scopes: ['org'] }, { key: 'mine', mirrors: { permission: 'user:manage:self' }, scopes: ['org'] }],
            rows: () => [rowOf('operation', 'x', '2026-11-24T20:00:00.000Z')],
        });
        const answer = await run(member(['user:manage:self', 'operations:view']), c);
        expect(c.calls[0].parts).toEqual(['mine']);
        expect(answer.groups[0].state).toBe('partial');
    });
});

describe("Operation and event gate as the board and the events list do", () => {
    it('both read their own subsets: operations:view, the Operations switch, never a Client', async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.operation.parts.map((p) => p.mirrors)).toEqual([{ subset: 'operations' }]);
        expect(WEEK_ADAPTERS.event.parts.map((p) => p.mirrors)).toEqual([{ subset: 'events' }]);
        for (const k of ['operation', 'event'] as const) {
            expect(gateFactsOf(WEEK_ADAPTERS[k].parts[0].mirrors, maps), k).toEqual({ clientDenied: true, permission: 'operations:view', feature: 'operations' });
        }
    });

    // The real parts in the real run, the reads spied: nothing is read unless the gate opens.
    const spied = () => {
        const reads: string[] = [];
        const wrap = <K extends 'operation' | 'event'>(k: K) => ({ ...WEEK_ADAPTERS[k], read: async () => { reads.push(k); return { rows: [], more: false, partial: false }; } });
        return { reads, adapters: registryOf({ operation: wrap('operation'), event: wrap('event') } as never) };
    };
    beforeEach(() => { h.realRun = true; });
    const runAs = async (permissions: string[], adapters: ReturnType<typeof spied>['adapters']) => runWeek({
        organizationId: ORG, viewer: member(permissions) as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
        maps: await liveGateMaps(), nowMs: NOW, adapters,
    });

    it('held and on: both read; without operations:view both absent, nothing read', async () => {
        const on = spied();
        expect((await runAs(['user:manage:self', 'operations:view'], on.adapters)).groups.map((g) => [g.kind, g.state])).toEqual([['operation', 'server'], ['event', 'server']]);
        expect(on.reads.sort()).toEqual(['event', 'operation']);
        const without = spied();
        expect((await runAs(['user:manage:self', 'operations:manage'], without.adapters)).groups).toEqual([]);
        expect(without.reads).toEqual([]);
    });

    it('Operations switched off: both ABSENT, nothing read; the switch unread: both failed, nothing read', async () => {
        h.switches = { operations: false };
        const off = spied();
        expect((await runAs(['user:manage:self', 'operations:view'], off.adapters)).groups).toEqual([]);
        expect(off.reads).toEqual([]);
        h.switches = { operations: null };
        const unread = spied();
        expect((await runAs(['user:manage:self', 'operations:view'], unread.adapters)).groups).toEqual([
            { kind: 'operation', state: 'failed', rows: [], more: false }, { kind: 'event', state: 'failed', rows: [], more: false },
        ]);
        expect(unread.reads).toEqual([]);
    });
});

// ── Watch gates as the cover does, shift as going on duty ───────────────────────────────────────────────
const { makeGate, gateParts } = await import('../lib/db/search/gates');
const { mayReadCover } = await import('../lib/db/dutyCover');

describe("Watch gates as the cover does, shift as going on duty", () => {
    const MATRIX: string[][] = [
        [], ['user:manage:self'], ['user:toggle_duty'], ['request:dispatch'], ['user:toggle_duty', 'request:dispatch'], ['request:triage'],
        ['operations:manage'], ['admin:access'], ['user:view:roster', 'operations:view'], ['*'],
    ];

    it('watch = mayReadCover over a permission matrix: the member\'s part, else the keeper\'s, never both read', async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.watch.parts.map((p) => [p.key, p.mirrors, p.otherwise === true])).toEqual([
            ['member', { permission: 'user:toggle_duty' }, false], ['keeper', { permission: 'request:dispatch' }, true],
        ]);
        for (const perms of MATRIX) {
            const held = await gateParts(makeGate(ORG, member(perms), maps), WEEK_ADAPTERS.watch.parts);
            expect(held !== null, perms.join(',') || 'none').toBe(mayReadCover(perms));
            if (held !== null) expect(held.open, perms.join(',')).toHaveLength(1);
        }
    });

    it("shift = duty:start's facts: user:toggle_duty, a Client refused by the namespace, no switch; Mine only", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.shift.parts.map((p) => p.mirrors)).toEqual([{ action: 'duty:start' }]);
        expect(gateFactsOf(WEEK_ADAPTERS.shift.parts[0].mirrors, maps)).toEqual({ clientDenied: true, permission: 'user:toggle_duty', feature: null });
        expect(fullPermissionMap['duty:start']).toBe('user:toggle_duty');
        expect(WEEK_ADAPTERS.shift.scopes).toEqual(['mine']);
    });

    it('a Client by role id holds neither part, whatever it holds', async () => {
        const maps = await liveGateMaps();
        const c = client(['user:manage:self', 'user:toggle_duty', 'request:dispatch']);
        expect(await gateParts(makeGate(ORG, c, maps), WEEK_ADAPTERS.watch.parts)).toBeNull();
        expect(await gateParts(makeGate(ORG, c, maps), WEEK_ADAPTERS.shift.parts)).toBeNull();
    });

    // The real parts in the real run, the reads spied: nothing is read unless the gate opens.
    beforeEach(() => { h.realRun = true; });
    it('outside the gate both are absent and neither reads; held, each reads once', async () => {
        const reads: string[] = [];
        const wrap = <K extends 'watch' | 'shift'>(k: K) => ({ ...WEEK_ADAPTERS[k], read: async () => { reads.push(k); return { rows: [], more: false, partial: false }; } });
        const adapters = registryOf({ watch: wrap('watch'), shift: wrap('shift') } as never);
        const run = async (permissions: string[]) => runWeek({
            organizationId: ORG, viewer: member(permissions) as never, scope: 'mine', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters,
        });
        expect((await run(['user:manage:self', 'operations:manage'])).groups).toEqual([]);
        expect(reads).toEqual([]);
        expect((await run(['user:manage:self', 'request:dispatch'])).groups.map((g) => g.kind)).toEqual(['watch']);
        expect((await run(['user:manage:self', 'user:toggle_duty'])).groups.map((g) => g.kind)).toEqual(['watch', 'shift']);
        expect(reads.sort()).toEqual(['shift', 'watch', 'watch']);
    });
});

// ── Gated as the four lists and the eras list are ─────────────────────────────────────────
const { readWeekOwedVotes } = await import('../lib/db/government/reads/lists');
const { BILL_VOTE_TYPE, MOTION_VOTE_TYPE, ELECTION_VOTE_TYPE, GOV_SOURCE } = await import('../lib/db/government/notices');
const { WEEK_GOV_OWED_RECORDS } = await import('../lib/week/kinds');
const { permissionSatisfied } = await import('../lib/permissionImplications');

describe("Gated as the four lists and the eras list are", () => {
    const MATRIX: string[][] = [
        [], ['user:manage:self'], ['gov:view'], ['gov:participate'], ['gov:admin'], ['admin:data:era'], ['operations:view'], ['*'],
    ];

    it("government = the four lists' facts, one part each (gov:view, the Government switch, a Client refused), never My unit", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.government.parts.map((p) => [p.key, p.mirrors, p.otherwise === true])).toEqual([
            ['elections', { subset: 'gov_elections' }, false], ['bills', { subset: 'gov_bills' }, false],
            ['motions', { subset: 'gov_motions' }, false], ['terms', { subset: 'gov_office' }, false],
        ]);
        for (const p of WEEK_ADAPTERS.government.parts) {
            expect(gateFactsOf(p.mirrors, maps), p.key).toEqual({ clientDenied: true, permission: 'gov:view', feature: 'government' });
        }
        expect(WEEK_ADAPTERS.government.scopes).toEqual(['mine', 'org']);
        // Held exactly when the lists' own permission is (as the read gate decides it), all four together, never some.
        for (const perms of MATRIX) {
            const held = await gateParts(makeGate(ORG, member(perms), maps), WEEK_ADAPTERS.government.parts);
            expect(held !== null, perms.join(',') || 'none').toBe(permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION.gov_elections));
            if (held !== null) expect(held.open.map((p) => p.key), perms.join(',')).toEqual(['elections', 'bills', 'motions', 'terms']);
        }
    });

    it("era = the eras list's facts: any member (no permission), the Logistics switch, a Client refused; never My unit", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.era.parts.map((p) => p.mirrors)).toEqual([{ subset: 'logistics_era' }]);
        expect(gateFactsOf(WEEK_ADAPTERS.era.parts[0].mirrors, maps)).toEqual({ clientDenied: true, permission: null, feature: 'logistics' });
        expect(WEEK_ADAPTERS.era.scopes).toEqual(['mine', 'org']);
        for (const perms of MATRIX) expect(await gateParts(makeGate(ORG, member(perms), maps), WEEK_ADAPTERS.era.parts), perms.join(',') || 'none').not.toBeNull();
    });

    it('a Client by role id holds no part of either, whatever it holds', async () => {
        const maps = await liveGateMaps();
        const c = client(['user:manage:self', 'gov:view', 'gov:admin', 'admin:data:era']);
        expect(await gateParts(makeGate(ORG, c, maps), WEEK_ADAPTERS.government.parts)).toBeNull();
        expect(await gateParts(makeGate(ORG, c, maps), WEEK_ADAPTERS.era.parts)).toBeNull();
    });

    it("the owed votes are read by the notices' own source and types; the owed tag's Government records are the three voted on", () => {
        expect(GOV_SOURCE).toBe('government');
        expect([BILL_VOTE_TYPE, MOTION_VOTE_TYPE, ELECTION_VOTE_TYPE]).toEqual(['bill_vote_open', 'motion_vote_open', 'election_voting_open']);
        expect([...WEEK_GOV_OWED_RECORDS]).toEqual(['election', 'bill', 'motion']);
        expect(typeof readWeekOwedVotes).toBe('function');
    });

    // The real parts in the real run, the reads spied: nothing is read unless the gate opens; off is absent, unread failed.
    beforeEach(() => { h.realRun = true; });
    it('outside the gate, or switched off, each is absent and reads nothing; a switch unread is failed', async () => {
        const reads: string[] = [];
        const wrap = <K extends 'government' | 'era'>(k: K) => ({ ...WEEK_ADAPTERS[k], read: async () => { reads.push(k); return { rows: [], more: false, partial: false }; } });
        const adapters = registryOf({ government: wrap('government'), era: wrap('era') } as never);
        const run = async (permissions: string[], scope: 'mine' | 'unit' | 'org' = 'org') => runWeek({
            organizationId: ORG, viewer: member(permissions) as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters,
        });
        expect((await run(['user:manage:self'])).groups.map((g) => g.kind)).toEqual(['era']);
        expect(reads).toEqual(['era']);
        expect((await run(['user:manage:self', 'gov:view'])).groups.map((g) => g.kind)).toEqual(['government', 'era']);
        h.switches = { government: false, logistics: false };
        reads.length = 0;
        expect((await run(['user:manage:self', 'gov:view'])).groups).toEqual([]);
        expect(reads).toEqual([]);
        h.switches = { government: null };
        expect((await run(['user:manage:self', 'gov:view'])).groups.map((g) => [g.kind, g.state])).toEqual([['government', 'failed'], ['era', 'server']]);
    });
});

// ── Gated as My hangar, the calendar, the officers' loans and the Academy's reads are ──────
describe("Gated as My hangar, the calendar, the loans list and the Academy's reads", () => {
    const MATRIX: string[][] = [
        [], ['user:manage:self'], ['fleet:manage_own'], ['fleet:view'], ['fleet:manage'], ['fleet:manage_own', 'fleet:manage'],
        ['academy:view'], ['academy:instruct'], ['academy:manage'], ['admin:access'], ['*'],
    ];
    const keysHeld = async (k: 'booking' | 'loan' | 'run', perms: string[], scope: 'mine' | 'org') => {
        const parts = WEEK_ADAPTERS[k].parts.filter((p) => p.scopes.includes(scope));
        const held = await gateParts(makeGate(ORG, member(perms), await liveGateMaps()), parts);
        return held === null ? null : held.open.map((p) => p.key);
    };

    it("booking = fleet_hangar's facts in Mine, fleet_calendar's in The org (the Fleet switch, a Client refused); never My unit", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.booking.parts.map((p) => [p.key, p.mirrors, p.otherwise === true, p.scopes])).toEqual([
            ['hangar', { subset: 'fleet_hangar' }, false, ['mine']], ['calendar', { subset: 'fleet_calendar' }, false, ['org']],
        ]);
        expect(gateFactsOf(WEEK_ADAPTERS.booking.parts[0].mirrors, maps)).toEqual({ clientDenied: true, permission: 'fleet:manage_own', feature: 'fleet' });
        expect(gateFactsOf(WEEK_ADAPTERS.booking.parts[1].mirrors, maps)).toEqual({ clientDenied: true, permission: 'fleet:manage', feature: 'fleet' });
        expect(WEEK_ADAPTERS.booking.scopes).toEqual(['mine', 'org']);
        for (const perms of MATRIX) {
            expect(await keysHeld('booking', perms, 'mine'), `mine ${perms.join(',')}`).toEqual(permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION.fleet_hangar) ? ['hangar'] : null);
            expect(await keysHeld('booking', perms, 'org'), `org ${perms.join(',')}`).toEqual(permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION.fleet_calendar) ? ['calendar'] : null);
        }
    });

    it("loan = My hangar's two reads in Mine (Out on loan, Lent to you), fleet_loans' facts in The org", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.loan.parts.map((p) => [p.key, p.mirrors, p.otherwise === true, p.scopes])).toEqual([
            ['out', { subset: 'fleet_hangar' }, false, ['mine']], ['lent', { subset: 'fleet_hangar' }, false, ['mine']], ['all', { subset: 'fleet_loans' }, false, ['org']],
        ]);
        expect(gateFactsOf(WEEK_ADAPTERS.loan.parts[2].mirrors, maps)).toEqual({ clientDenied: true, permission: 'fleet:manage', feature: 'fleet' });
        for (const perms of MATRIX) {
            expect(await keysHeld('loan', perms, 'mine'), `mine ${perms.join(',')}`).toEqual(permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION.fleet_hangar) ? ['out', 'lent'] : null);
            expect(await keysHeld('loan', perms, 'org'), `org ${perms.join(',')}`).toEqual(permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION.fleet_loans) ? ['all'] : null);
        }
    });

    it("run = Learning's and the runs list's facts in Mine; the runs list, else the course page's open intakes, in The org", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.run.parts.map((p) => [p.key, p.mirrors, p.otherwise === true, p.scopes])).toEqual([
            ['learning', { subset: 'academy_learning' }, false, ['mine']], ['held', { subset: 'academy_runs' }, false, ['mine']],
            ['all', { subset: 'academy_runs' }, false, ['org']], ['intakes', { subset: 'academy_course' }, true, ['org']],
        ]);
        for (const p of WEEK_ADAPTERS.run.parts) {
            expect(gateFactsOf(p.mirrors, maps), p.key).toEqual({ clientDenied: true, permission: SUBSET_REQUIRED_PERMISSION[(p.mirrors as { subset: string }).subset], feature: 'academy' });
        }
        expect(SUBSET_REQUIRED_PERMISSION.academy_runs).toBe('academy:instruct');
        expect(SUBSET_REQUIRED_PERMISSION.academy_course).toBe('academy:view');
        for (const perms of MATRIX) {
            const view = permissionSatisfied(perms, 'academy:view');
            const instruct = permissionSatisfied(perms, 'academy:instruct');
            expect(await keysHeld('run', perms, 'mine'), `mine ${perms.join(',')}`).toEqual(view ? (instruct ? ['learning', 'held'] : ['learning']) : null);
            // The intakes are read only when the runs list is not held (never both).
            expect(await keysHeld('run', perms, 'org'), `org ${perms.join(',')}`).toEqual(instruct ? ['all'] : view ? ['intakes'] : null);
        }
    });

    it('a Client by role id holds no part of any, whatever it holds', async () => {
        const maps = await liveGateMaps();
        const c = client(['user:manage:self', 'fleet:manage_own', 'fleet:manage', 'academy:manage']);
        for (const k of ['booking', 'loan', 'run'] as const) expect(await gateParts(makeGate(ORG, c, maps), WEEK_ADAPTERS[k].parts), k).toBeNull();
    });

    // The real parts in the real run, the reads spied: nothing is read unless the gate opens; off is absent, unread failed.
    beforeEach(() => { h.realRun = true; });
    it('outside the gate, or Fleet or the Academy switched off, each is absent and reads nothing; a switch unread is failed', async () => {
        const reads: string[] = [];
        const wrap = <K extends 'booking' | 'loan' | 'run'>(k: K) => ({ ...WEEK_ADAPTERS[k], read: async (a: { parts: readonly string[] }) => { reads.push(`${k}:${a.parts.join('+')}`); return { rows: [], more: false, partial: false }; } });
        const adapters = registryOf({ booking: wrap('booking'), loan: wrap('loan'), run: wrap('run') } as never);
        const run = async (permissions: string[], scope: 'mine' | 'unit' | 'org') => runWeek({
            organizationId: ORG, viewer: member(permissions) as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters,
        });
        expect((await run(['user:manage:self'], 'mine')).groups).toEqual([]);
        expect(reads).toEqual([]);
        expect((await run(['user:manage:self', 'fleet:manage_own', 'academy:view'], 'mine')).groups.map((g) => g.kind)).toEqual(['booking', 'loan', 'run']);
        expect(reads.sort()).toEqual(['booking:hangar', 'loan:out+lent', 'run:learning']);
        reads.length = 0;
        expect((await run(['user:manage:self', 'fleet:manage', 'academy:instruct'], 'org')).groups.map((g) => g.kind)).toEqual(['booking', 'loan', 'run']);
        expect(reads.sort()).toEqual(['booking:calendar', 'loan:all', 'run:all']);
        reads.length = 0;
        h.switches = { fleet: false, academy: false };
        expect((await run(['user:manage:self', 'fleet:manage_own', 'fleet:manage', 'academy:manage'], 'mine')).groups).toEqual([]);
        expect((await run(['user:manage:self', 'fleet:manage_own', 'fleet:manage', 'academy:manage'], 'org')).groups).toEqual([]);
        expect(reads).toEqual([]);
        h.switches = { fleet: null };
        expect((await run(['user:manage:self', 'fleet:manage_own', 'academy:view'], 'mine')).groups.map((g) => [g.kind, g.state])).toEqual([['booking', 'failed'], ['loan', 'failed'], ['run', 'server']]);
    });
});

const { PEOPLE_OPS_CASEWORK_PERMISSION } = await import('../lib/peopleOps');

describe("Gated as the seats, the hr bundle, Recruitment, the record, Onboarding and the contract list", () => {
    const MATRIX: string[][] = [
        [], ['user:manage:self'], ['hr:view'], ['hr:recruiter'], ['hr:manager'], ['hr:admin'], ['hr:view', 'hr:recruiter'], ['admin:user:update'],
        ['marketplace:contract'], ['marketplace:sell_as_org'], ['admin:access'], ['*'],
    ];
    const keysHeld = async (k: 'interview' | 'onboarding' | 'milestone', perms: string[], scope: 'mine' | 'org') => {
        const parts = WEEK_ADAPTERS[k].parts.filter((p) => p.scopes.includes(scope));
        const held = await gateParts(makeGate(ORG, member(perms), await liveGateMaps()), parts);
        return held === null ? null : held.open.map((p) => p.key);
    };

    it("interview = the seats (people_interviews, any member) and the hr bundle (hr:view) in Mine; Recruitment's gate (hr:recruiter) in The org", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.interview.parts.map((p) => [p.key, p.mirrors, p.otherwise === true, p.scopes])).toEqual([
            ['seats', { subset: 'people_interviews' }, false, ['mine']], ['own', { subset: 'hr' }, false, ['mine']],
            ['all', { subset: 'people_recruitment' }, false, ['org']],
        ]);
        expect(gateFactsOf(WEEK_ADAPTERS.interview.parts[0].mirrors, maps)).toEqual({ clientDenied: true, permission: null, feature: 'hr' });
        expect(gateFactsOf(WEEK_ADAPTERS.interview.parts[1].mirrors, maps)).toMatchObject({ permission: 'hr:view', feature: 'hr' });
        expect(gateFactsOf(WEEK_ADAPTERS.interview.parts[2].mirrors, maps)).toEqual({ clientDenied: true, permission: 'hr:recruiter', feature: 'hr' });
        // people_interviews?scope=all is the casework permission in its handler; people_recruitment's map entry says the same.
        expect(SUBSET_REQUIRED_PERMISSION.people_recruitment).toBe(PEOPLE_OPS_CASEWORK_PERMISSION);
        expect(WEEK_ADAPTERS.interview.scopes).toEqual(['mine', 'org']);
        for (const perms of MATRIX) {
            const view = permissionSatisfied(perms, 'hr:view');
            expect(await keysHeld('interview', perms, 'mine'), `mine ${perms.join(',')}`).toEqual(view ? ['seats', 'own'] : ['seats']);
            expect(await keysHeld('interview', perms, 'org'), `org ${perms.join(',')}`).toEqual(permissionSatisfied(perms, PEOPLE_OPS_CASEWORK_PERMISSION) ? ['all'] : null);
        }
    });

    it("onboarding = the member record (any member, never a Client) in Mine; the Onboarding page's gate (hr:recruiter) in The org", async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.onboarding.parts.map((p) => [p.key, p.mirrors, p.otherwise === true, p.scopes])).toEqual([
            ['record', { subset: 'personnel_record' }, false, ['mine']], ['all', { subset: 'people_onboarding' }, false, ['org']],
        ]);
        expect(gateFactsOf(WEEK_ADAPTERS.onboarding.parts[0].mirrors, maps)).toEqual({ clientDenied: true, permission: null, feature: null });
        expect(gateFactsOf(WEEK_ADAPTERS.onboarding.parts[1].mirrors, maps)).toEqual({ clientDenied: true, permission: 'hr:recruiter', feature: 'hr' });
        for (const perms of MATRIX) {
            expect(await keysHeld('onboarding', perms, 'mine'), `mine ${perms.join(',')}`).toEqual(['record']);
            expect(await keysHeld('onboarding', perms, 'org'), `org ${perms.join(',')}`).toEqual(permissionSatisfied(perms, SUBSET_REQUIRED_PERMISSION.people_onboarding) ? ['all'] : null);
        }
    });

    it('milestone = marketplace:contracts in both scopes (a Client refused by the gate itself)', async () => {
        const maps = await liveGateMaps();
        expect(WEEK_ADAPTERS.milestone.parts.map((p) => [p.key, p.mirrors, p.otherwise === true, p.scopes])).toEqual([
            ['mine', { action: 'marketplace:contracts' }, false, ['mine']], ['org', { action: 'marketplace:contracts' }, false, ['org']],
        ]);
        for (const p of WEEK_ADAPTERS.milestone.parts) expect(gateFactsOf(p.mirrors, maps), p.key).toEqual({ clientDenied: false, permission: 'marketplace:contract', feature: null });
        expect(OPTIONAL_FEATURE_NAMESPACES['marketplace:'].exempt).toContain('marketplace:contracts');
        for (const perms of MATRIX) {
            const held = permissionSatisfied(perms, 'marketplace:contract');
            expect(await keysHeld('milestone', perms, 'mine'), `mine ${perms.join(',')}`).toEqual(held ? ['mine'] : null);
            expect(await keysHeld('milestone', perms, 'org'), `org ${perms.join(',')}`).toEqual(held ? ['org'] : null);
        }
    });

    it('a Client by role id holds no part of any, whatever it holds', async () => {
        const maps = await liveGateMaps();
        const c = client(['user:manage:self', 'hr:view', 'hr:admin', 'admin:user:update', 'marketplace:contract', 'marketplace:sell_as_org']);
        for (const k of ['interview', 'onboarding', 'milestone'] as const) expect(await gateParts(makeGate(ORG, c, maps), WEEK_ADAPTERS[k].parts), k).toBeNull();
    });

    // The real parts in the real run, the reads spied: nothing is read unless the gate opens; off is absent, unread failed.
    beforeEach(() => { h.realRun = true; });
    it('outside the gate, or People Ops switched off, the interview is absent and reads nothing; the Marketplace off leaves the milestones read', async () => {
        const reads: string[] = [];
        const wrap = <K extends 'interview' | 'milestone'>(k: K) => ({ ...WEEK_ADAPTERS[k], read: async (a: { parts: readonly string[] }) => { reads.push(`${k}:${a.parts.join('+')}`); return { rows: [], more: false, partial: false }; } });
        const adapters = registryOf({ interview: wrap('interview'), milestone: wrap('milestone') } as never);
        const run = async (permissions: string[], scope: 'mine' | 'org') => runWeek({
            organizationId: ORG, viewer: member(permissions) as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters,
        });
        expect((await run(['user:manage:self'], 'org')).groups).toEqual([]);
        expect(reads).toEqual([]);
        expect((await run(['user:manage:self', 'hr:view', 'marketplace:contract'], 'mine')).groups.map((g) => g.kind)).toEqual(['interview', 'milestone']);
        expect(reads.sort()).toEqual(['interview:seats+own', 'milestone:mine']);
        reads.length = 0;
        expect((await run(['user:manage:self', 'hr:recruiter', 'marketplace:contract'], 'org')).groups.map((g) => g.kind)).toEqual(['interview', 'milestone']);
        expect(reads.sort()).toEqual(['interview:all', 'milestone:org']);
        reads.length = 0;
        h.switches = { hr: false, marketplace: false };
        expect((await run(['user:manage:self', 'hr:view', 'hr:recruiter', 'marketplace:contract'], 'mine')).groups.map((g) => g.kind)).toEqual(['milestone']);
        expect((await run(['user:manage:self', 'hr:view', 'hr:recruiter', 'marketplace:contract'], 'org')).groups.map((g) => g.kind)).toEqual(['milestone']);
        expect(reads.sort()).toEqual(['milestone:mine', 'milestone:org']);
        h.switches = { hr: null };
        expect((await run(['user:manage:self', 'hr:view'], 'mine')).groups.map((g) => [g.kind, g.state])).toEqual([['interview', 'failed']]);
    });

    it("onboarding reads the People Ops switch as the record does: off is absent and unread is failed in Mine, before any read", async () => {
        const adapters = registryOf({ onboarding: WEEK_ADAPTERS.onboarding } as never);
        const run = async (scope: 'mine' | 'org') => runWeek({
            organizationId: ORG, viewer: member(['user:manage:self', 'hr:recruiter']) as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters,
        });
        h.switches = { hr: false };
        expect((await run('mine')).groups).toEqual([]);
        expect((await run('org')).groups).toEqual([]);
        h.switches = { hr: null };
        expect((await run('mine')).groups.map((g) => [g.kind, g.state, g.rows.length])).toEqual([['onboarding', 'failed', 0]]);
        expect((await run('org')).groups.map((g) => [g.kind, g.state, g.rows.length])).toEqual([['onboarding', 'failed', 0]]);
    });
});
