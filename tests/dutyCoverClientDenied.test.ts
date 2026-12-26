import { describe, it, expect, vi, beforeEach } from "vitest";

// =============================================================================
// The Client belt on watches, by the system Client ROLE ID, whatever the role holds.
//   - `duty_cover` is in SUBSET_DENIED_TO_CLIENTS: a Client holding user:toggle_duty AND request:dispatch is refused
//     above the handler gate, and the reader never runs;
//   - every watch verb (the keeper's three, claim and drop) and duty:start with a watchId is refused by the `duty:`
//     namespace (CLIENT_DENIED_NAMESPACES) before any handler runs; a member reaches the handler.
// (The board's own watch line for a Client by role id: tests/coverReadHonest.test.ts.)
// The REAL api/query.ts and api/services.ts, lib/db mocked at the barrel (tests/dutyClientBelt.test.ts's harness).
// =============================================================================

const h = vi.hoisted(() => ({ ctx: null as any, user: null as any, covers: [] as Array<{ viewer: any; opts: any }>, calls: [] as string[] }));

const CLIENT_ROLE = 1;

function anyBuilder(answer: () => unknown) {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'neq', 'is', 'not', 'order', 'limit', 'gt', 'gte', 'lt', 'lte', 'in', 'or', 'range', 'single', 'maybeSingle', 'update', 'insert', 'upsert', 'delete']) b[m] = () => b;
    b.then = (resolve: any, reject?: any) => Promise.resolve(answer()).then(resolve, reject);
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: () => anyBuilder(() => ({ data: [], error: null })) },
    isClientCaller: async (_o: string, u: { roleId?: number | null } | null) => !u || u.roleId === CLIENT_ROLE,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db', async () => {
    const { mayReadCover } = await import('../lib/db/dutyCover');
    return {
        isClientCaller: async (_o: any, u: any) => u?.roleId === CLIENT_ROLE,
        supabase: anyBuilder(() => ({ count: 1, data: { id: 4 }, error: null })),
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        getUserByAuthId: async () => h.user,
        resolveActingUser: async (u: any) => u,
        findActiveBan: async () => null,
        getBanNotice: async () => null,
        getAllSettings: async () => ({ brandingConfig: { name: 'Org', dutyMode: 'watches' } }),
        getSystemRoles: async () => ({ client: { id: CLIENT_ROLE }, admin: { id: 4 } }),
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        isModuleOn: async () => true,
        isGovernmentEnabled: async () => true,
        mayReadCover,
        addWatches: async () => { h.calls.push("addWatches"); return { added: 0 }; },
        repeatWatchWeek: async () => { h.calls.push("repeatWatchWeek"); return { added: 0 }; },
        removeWatch: async () => { h.calls.push("removeWatch"); return { removed: true }; },
        claimWatch: async () => { h.calls.push("claimWatch"); return {}; },
        dropWatch: async () => { h.calls.push("dropWatch"); return { dropped: true }; },
        startShift: async () => { h.calls.push("startShift"); return {}; },
        getDutyCover: async (_org: string, viewer: any, opts: any) => {
            h.covers.push({ viewer, opts });
            return { mode: 'watches', timeZone: 'UTC', week: 0, startsAt: 'a', endsAt: 'b', slots: [], meta: { cap: 400, returned: 0, saturated: false, oldestIncludedAt: null }, gaps: 0 };
        },
    };
});

const query = (await import("../api/query")).default;
const { SUBSET_DENIED_TO_CLIENTS } = await import("../api/query");
const services = await import("../api/services");
const { cache } = await import("../lib/cache");

const ORG = "org-1";
const EVERYTHING = ["user:toggle_duty", "request:dispatch", "admin:access"];
const base = { organizationId: ORG, tokensValidFrom: null, auth_user_id: "u" };
const CLIENT = { ...base, id: 5, roleId: CLIENT_ROLE, role: "Client", permissions: EVERYTHING };
const KEEPER = { ...base, id: 10, roleId: 3, role: "Dispatcher", permissions: EVERYTHING };
const SLOT = "e1e1e1e1-0000-4000-8000-000000000001";
const VERBS = ["duty:add_watches", "duty:repeat_week", "duty:remove_watch", "duty:claim_watch", "duty:drop_watch", "duty:start"];

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function read(q: Record<string, string>) {
    const res = mockRes();
    await query({ method: "GET", query: q, headers: { cookie: "myrsi_session=tok" } } as any, res);
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services.default({ method: "POST", body: { action, payload }, headers: { cookie: "myrsi_session=tok" } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: "TENANT", organizationId: ORG, ownerId: "owner-auth-id", slug: "org" };
    h.covers = [];
    h.calls = [];
    cache.clear();
});

describe("duty_cover, by the Client ROLE ID", () => {
    it("is in SUBSET_DENIED_TO_CLIENTS", () => {
        expect(SUBSET_DENIED_TO_CLIENTS).toContain("duty_cover");
    });

    it("a Client holding both gates is refused; the reader never runs; a keeper on another role reads it", async () => {
        h.user = { ...CLIENT };
        expect((await read({ target: "state", subset: "duty_cover" })).statusCode).toBe(403);
        expect(h.covers).toHaveLength(0);
        h.user = { ...KEEPER };
        expect((await read({ target: "state", subset: "duty_cover" })).statusCode).toBe(200);
        expect(h.covers).toHaveLength(1);
    });
});

describe("the watch verbs, by the namespace", () => {
    it("a Client holding every permission reaches no watch handler", async () => {
        h.user = { ...CLIENT };
        for (const a of VERBS) expect((await dispatch(a, { watchId: SLOT })).statusCode, a).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it("a member on another role reaches each handler", async () => {
        h.user = { ...KEEPER };
        for (const a of VERBS) expect((await dispatch(a, { watchId: SLOT })).statusCode, a).toBe(200);
        expect(h.calls.sort()).toEqual(["addWatches", "claimWatch", "dropWatch", "removeWatch", "repeatWatchWeek", "startShift"]);
    });
});
