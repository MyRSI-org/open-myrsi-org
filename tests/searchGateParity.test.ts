import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every kind is gated as the read it mirrors, from the same maps, and the action sits on the dispatcher's lists as the
// plan names them.
//   - each registered kind's facts (the Client refusal, the permission, the module switch) equal what its mirror's maps
//     say, and its switch is the module lib/search/kinds.ts declares it under: a kind whose mirror is dropped or changed is
//     red here before it is a leak;
//   - kinds.ts and the registry agree.
//   - every optional module has a kind or a line in SEARCH_UNCOVERED, with its reason;
//   - through the REAL dispatcher: a Client is refused by role id whatever its role holds, and nothing is searched; the
//     lock leaves it working (a read); no portal or landing context reaches it; any member session may call it.
//   - The recents' re-check is the same action through the same door: a Client is refused before anything is checked, a
//     portal context reaches nothing, the org and the viewer are the session's; every registered kind answers one, and
//     every searched kind (and only those) has an id shape.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    locked: false,
    audits: [] as any[],
    runs: [] as any[],
    rechecks: [] as any[],
    switches: {} as Record<string, boolean | null>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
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
    // The request kind's match list lives in lib/db.ts (searchMatrix reads the real one).
    REQUEST_SEARCH_COLUMNS: ['id'],
}));
// The kinds' gate (lib/db/search/gates.ts) reads the Client answer and the switches here; the real re-check is run below.
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    moduleSwitchOf: async (_o: any, key: string) => (key in h.switches ? h.switches[key] : true),
}));
vi.mock('../lib/db/search/recheck', () => ({
    runRecheck: async (input: any) => { h.rechecks.push(input); return { records: [], failed: [] }; },
}));
vi.mock('../lib/db/search/run', () => ({
    runSearch: async (input: any) => { h.runs.push(input); return { groups: [], queryUsed: input.query.queryUsed }; },
}));

const services = (await import('../api/services')).default;
const {
    actions, fullPermissionMap, PROTECTED_PREFIXES, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, isLockExemptAction,
    perUserActionLimiter, validatePermissionMap,
} = await import('../api/services');
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');
const { liveGateMaps } = await import('../api/actions/search');
const { gateFactsOf } = await import('../lib/db/search/gates');
const { SEARCH_ADAPTERS, SEARCH_UNCOVERED, partsOf, registeredKinds } = await import('../lib/db/search/registry');
const { SEARCH_KINDS, SEARCH_KIND_SPECS, SEARCHED_KINDS, SEARCH_ID_SHAPES, SEARCH_TWO_MIRROR_KINDS } = await import('../lib/search/kinds');
const { MODULES } = await import('../lib/modules');
const { searchLimiter } = await import('../lib/authRateLimit');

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
async function dispatch(payload: Record<string, unknown> = { q: 'kestrel' }) {
    const res = mockRes();
    await services({ method: 'POST', body: { action: 'search:global', payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member(['user:manage:self']);
    h.locked = false;
    h.audits = [];
    h.runs = [];
    h.rechecks = [];
    perUserActionLimiter._reset();
    searchLimiter._reset();
});

/** A mirror's facts read straight from the maps, as the read it mirrors is gated. */
function factsFromTheMaps(mirror: { subset?: string; action?: string; permission?: string }) {
    if (mirror.subset !== undefined) {
        return {
            permission: SUBSET_REQUIRED_PERMISSION[mirror.subset] ?? null,
            feature: SUBSET_REQUIRED_FEATURE[mirror.subset] ?? null,
            clientDenied: SUBSET_DENIED_TO_CLIENTS.includes(mirror.subset),
        };
    }
    if (mirror.action !== undefined) {
        const a = mirror.action;
        const ns = Object.entries(OPTIONAL_FEATURE_NAMESPACES).find(([p, g]) => a.startsWith(p) && !(g.exempt ?? []).includes(a));
        const perm = fullPermissionMap[a];
        return {
            permission: perm === 'user:manage:self' ? null : perm,
            feature: ns ? (ns[1].source === 'government' ? 'government' : ns[1].feature) : null,
            clientDenied: CLIENT_DENIED_NAMESPACES.some((p) => a.startsWith(p)),
        };
    }
    return { permission: mirror.permission ?? null, feature: null, clientDenied: false };
}

describe("each kind's facts equal its mirror's maps", () => {
    it('every registered kind, each of its parts field by field, and its switches are the modules kinds.ts declares', async () => {
        const maps = await liveGateMaps();
        const kinds = registeredKinds();
        expect(kinds.length).toBeGreaterThan(0);
        for (const k of kinds) {
            const adapter = SEARCH_ADAPTERS[k];
            if (!adapter) throw new Error(k);
            // A two-mirror kind's parts, each on its own mirror; a one-mirror kind is one part.
            const switches = new Set<string>();
            for (const part of partsOf(adapter)) {
                const facts = gateFactsOf(part.mirrors, maps);
                expect(facts, `${k}.${part.key}`).toEqual(factsFromTheMaps(part.mirrors as never));
                if (facts.feature !== null) switches.add(facts.feature);
            }
            expect([...switches].sort(), `${k}: its switches`).toEqual([...SEARCH_KIND_SPECS[k].modules].sort());
        }
    });

    it('A two-mirror kind registers two parts, keyed apart, on two different mirrors; every other kind one mirror', () => {
        for (const k of registeredKinds()) {
            const adapter = SEARCH_ADAPTERS[k];
            if (!adapter) throw new Error(k);
            const parts = partsOf(adapter);
            if ((SEARCH_TWO_MIRROR_KINDS as readonly string[]).includes(k)) {
                expect('parts' in adapter, k).toBe(true);
                expect(parts, k).toHaveLength(2);
                expect(parts[0].key, k).not.toBe(parts[1].key);
                expect(JSON.stringify(parts[0].mirrors), k).not.toBe(JSON.stringify(parts[1].mirrors));
            } else {
                expect('parts' in adapter, k).toBe(false);
                expect(parts, k).toHaveLength(1);
            }
        }
    });

    it('every mirror names something the front doors gate: a mapped subset, a registered action, a permission', () => {
        const coreSubsets = ['requests'];
        for (const m of registeredKinds().flatMap((k) => partsOf(SEARCH_ADAPTERS[k] as never).map((p) => ({ k, ...(p.mirrors as { subset?: string; action?: string; permission?: string }) })))) {
            const k = m.k;
            if (m.subset !== undefined) {
                const mapped = m.subset in SUBSET_REQUIRED_PERMISSION || m.subset in SUBSET_REQUIRED_FEATURE || coreSubsets.includes(m.subset);
                expect(mapped, `${k}: ${m.subset}`).toBe(true);
            } else if (m.action !== undefined) {
                expect(typeof actions[m.action], `${k}: ${m.action}`).toBe('function');
                expect(fullPermissionMap[m.action], `${k}: ${m.action} mapped`).toBeTruthy();
            } else {
                expect(m.permission, k).toMatch(/^[a-z]+:[a-z_:]+$/);
            }
        }
    });

    it('An event mirrors the events list: operations:view, the Operations switch, refused to a Client, dated, no @', async () => {
        const adapter = SEARCH_ADAPTERS.event;
        expect(adapter.mirrors).toEqual({ subset: 'events' });
        expect(gateFactsOf(adapter.mirrors, await liveGateMaps())).toEqual({ permission: 'operations:view', feature: 'operations', clientDenied: true });
        expect(SEARCH_KIND_SPECS.event).toMatchObject({ modules: ['operations'], dated: true, involves: false });
        expect([...adapter.matches]).toEqual(['title', 'place_label']);
    });

    it('an unmapped mirrored action fails closed: a permission nobody holds', async () => {
        const facts = gateFactsOf({ action: 'intel:not_an_action' }, await liveGateMaps());
        expect(facts.permission).toBe('search:unmapped');
    });
});

const T2A_KINDS: readonly string[] = ['advisory', 'ledger', 'law', 'order'];

describe('kinds.ts and the registry agree', () => {
    it("Every kind has its registry line; the two facts are the same", () => {
        expect(Object.keys(SEARCH_ADAPTERS).sort()).toEqual([...SEARCH_KINDS].sort());
        expect(SEARCH_KINDS.filter((k) => SEARCH_KIND_SPECS[k].lane === 'T1').filter((k) => !registeredKinds().includes(k))).toEqual([]);
        expect(T2A_KINDS.filter((k) => !(registeredKinds() as string[]).includes(k))).toEqual([]);
        for (const k of registeredKinds()) {
            const a = SEARCH_ADAPTERS[k];
            expect(a?.kind, k).toBe(k);
            expect(a?.dated, `${k} dated`).toBe(SEARCH_KIND_SPECS[k].dated);
            expect(a?.involves, `${k} involves`).toBe(SEARCH_KIND_SPECS[k].involves);
            // Never a case (its parties are the most sensitive relation), never Intelligence authorship, never a partner.
            if (['case', 'subject', 'report', 'advisory', 'partner'].includes(k)) expect(a?.involves, `${k} never takes @`).toBe(false);
            expect(a?.matches.length, `${k} matches`).toBeGreaterThan(0);
            for (const part of partsOf(a as never)) {
                expect(part.statements, `${k}.${part.key} statements`).toBeGreaterThanOrEqual(1);
                expect(typeof part.read, `${k}.${part.key} read`).toBe('function');
                expect(part.recheck.statements, `${k}.${part.key} recheck statements`).toBeGreaterThanOrEqual(1);
                expect(typeof part.recheck.read, `${k}.${part.key} recheck`).toBe('function');
            }
        }
        // A re-check can name exactly the kinds a search reads: each has an id shape, and no other kind has one.
        expect(Object.keys(SEARCH_ID_SHAPES).sort()).toEqual([...SEARCHED_KINDS].sort());
        expect(registeredKinds().sort()).toEqual([...SEARCHED_KINDS].sort());
    });

    it('every optional module has a kind or a line in SEARCH_UNCOVERED, and every line says why', () => {
        const covered = new Set([
            ...SEARCH_KINDS.flatMap((k) => SEARCH_KIND_SPECS[k].modules),
            ...SEARCH_UNCOVERED.flatMap((l) => l.modules ?? []),
        ]);
        const missing = MODULES.map((m) => m.key).filter((key) => !covered.has(key));
        expect(missing).toEqual([]);
        for (const line of SEARCH_UNCOVERED) {
            expect(line.what.length, line.what).toBeGreaterThan(3);
            expect(line.reason.length, line.what).toBeGreaterThan(10);
            expect(line.reason, line.what).not.toMatch(/—/);
        }
    });
});

describe('the re-check through the real dispatcher', () => {
    const asked = { recheck: [{ kind: 'member', id: '20' }] };

    it('a Client is refused by role id, whatever its role holds, and nothing is checked', async () => {
        h.user = client(['user:manage:self', 'user:view:roster', 'operations:manage', 'intel:manage', 'request:dispatch', 'admin:access']);
        const res = await dispatch(asked);
        expect(res.statusCode).toBe(403);
        expect(h.audits.some((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.rechecks).toEqual([]);
    });

    it("no portal or landing context reaches it; the org and the viewer are the session's, never the payload's", async () => {
        h.ctx = { type: 'PORTAL', organizationId: null };
        expect((await dispatch(asked)).statusCode).toBe(403);
        expect(h.rechecks).toEqual([]);
        h.ctx = { ...TENANT };
        const res = await dispatch({ ...asked, organizationId: 'org-evil', userId: 99 });
        expect(res.statusCode).toBe(200);
        expect(h.rechecks[0].organizationId).toBe(ORG);
        expect(h.rechecks[0].viewer.id).toBe(6);
        expect(h.rechecks[0].items).toEqual([{ kind: 'member', id: '20' }]);
        expect(h.runs).toEqual([]);
    });

    it('a refused re-check answers 400 in words and checks nothing', async () => {
        const res = await dispatch({ recheck: [{ kind: 'hull', id: 'not-a-hull' }] });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('A recent record could not be read. Clear your recents, then open the record again.');
        expect(h.rechecks).toEqual([]);
    });

    // Every declared kind is searched, so the refusal for a kind not yet read cannot be reached; what can is a kind this
    // viewer may not read. The REAL re-check (the dispatcher's is mocked above) through the kinds' own gate: without the
    // permission, or with the module off, nothing of that kind is read and the answer is an id that names nothing.
    it('a re-check of a kind the viewer may not read (its permission, its switch) reads nothing and answers as nothing', async () => {
        const { runRecheck: realRecheck } = await vi.importActual<typeof import('../lib/db/search/recheck')>('../lib/db/search/recheck');
        const read = vi.fn(async () => [{ kind: 'hull' as const, id: '5', title: 'Kestrel', sub: '', link: '?view=fleet&hull=5' }]);
        const hull = { kind: 'hull', mirrors: { subset: 'fleet_register' }, dated: false, involves: false, statements: 1, matches: ['custom_name'], read: async () => ({ rows: [], more: false, state: 'server' as const }), recheck: { statements: 1, read } };
        const adapters = Object.fromEntries(SEARCH_KINDS.map((k) => [k, k === 'hull' ? hull : null])) as any;
        const ask = async (viewer: any) => realRecheck({ organizationId: ORG, viewer, items: [{ kind: 'hull', id: '5' }], maps: await liveGateMaps(), adapters });
        const nothing = { records: [], failed: [] };
        // The control: the permission held and the module on, the record is read and answered (so a refusal is the gate's).
        expect((await ask(member(['user:manage:self', 'fleet:view']))).records.map((r: any) => r.id)).toEqual(['5']);
        expect(read).toHaveBeenCalledTimes(1);
        // No fleet:view (the subset's permission).
        expect(await ask(member(['user:manage:self']))).toEqual(nothing);
        // The permission held, Fleet switched off.
        h.switches = { fleet: false };
        expect(await ask(member(['user:manage:self', 'fleet:view']))).toEqual(nothing);
        expect(read).toHaveBeenCalledTimes(1);
        h.switches = {};
    });
});

describe("the dispatcher's lists", () => {
    it('search:global is user:manage:self, under search: (protected and Client-denied), lock-exempt, under no module switch', () => {
        expect(fullPermissionMap['search:global']).toBe('user:manage:self');
        expect(PROTECTED_PREFIXES).toContain('search:');
        expect(CLIENT_DENIED_NAMESPACES).toContain('search:');
        expect(isLockExemptAction('search:global')).toBe(true);
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES).some((ns) => 'search:global'.startsWith(ns))).toBe(false);
        const drift = validatePermissionMap();
        expect(drift.missing.filter((a) => a.startsWith('search:'))).toEqual([]);
        expect(drift.stale.filter((a) => a.startsWith('search:'))).toEqual([]);
    });

    it('a Client is refused by role id, whatever its role holds, audited, and nothing is searched', async () => {
        h.user = client(['user:manage:self', 'user:view:roster', 'operations:manage', 'intel:manage', 'request:dispatch', 'admin:access']);
        const res = await dispatch();
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.audits.some((a) => a.event === 'authz.client_namespace.denied')).toBe(true);
        expect(h.runs).toEqual([]);
    });

    it('any member session may search (the gates are each kind\'s), and the lock leaves it working', async () => {
        expect((await dispatch()).statusCode).toBe(200);
        h.locked = true;
        const res = await dispatch();
        expect(res.statusCode).toBe(200);
        expect(h.runs).toHaveLength(2);
        expect(h.runs[1].organizationId).toBe(ORG);
        expect(h.runs[1].viewer.id).toBe(6);
    });

    it('no portal or landing context reaches it: the org is the tenant\'s, never the payload\'s', async () => {
        h.ctx = { type: 'PORTAL', organizationId: null };
        const res = await dispatch();
        expect(res.statusCode).toBe(403);
        expect(h.runs).toEqual([]);
        h.ctx = { ...TENANT };
        await dispatch({ q: 'kestrel', organizationId: 'org-evil', userId: 99 });
        expect(h.runs[0].organizationId).toBe(ORG);
        expect(h.runs[0].viewer.id).toBe(6);
    });
});
