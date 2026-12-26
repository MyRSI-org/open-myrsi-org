import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// List metas on the wire: gated with their lists, never shadowed, never orphaned
// =============================================================================
// A list's meta is a fact ABOUT the list: `usersMeta.returned` is the org's member count,
// `warrantsMeta` is warrant volume plus the oldest warrant's date. So each meta reaches exactly
// the callers its list reaches, and never rides without it.
//   * usersMeta is dropped for a non-staff caller whether or not `users` is present;
//   * an orphan meta (a settings row of that name — the blob is spread flat into `main` and the
//     bundle) is dropped for everyone, and on `main` a settings row can never stand in for the
//     server's own reading, nor for a roster that failed to read.
// The handler (api/query.ts) is REAL; lib/db is a controllable stub. getState's own assembly is
// pinned against the real reader in tests/listMetaState.test.ts.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    bundle: {} as Record<string, unknown>,
    main: {} as Record<string, unknown>,
    settings: {} as Record<string, unknown>,
    warrantsState: {} as Record<string, unknown>,
    requestsState: {} as Record<string, unknown>,
}));

function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getSystemRoles: async () => ({ admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getActiveTenantNotices: async () => [],
    getAllSettings: async () => ({ ...h.settings }),
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }),
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getMainState: async () => JSON.parse(JSON.stringify(h.main)),
    getWarrantsState: async () => JSON.parse(JSON.stringify(h.warrantsState)),
    getRequestsState: async () => JSON.parse(JSON.stringify(h.requestsState)),
    getState: async () => JSON.parse(JSON.stringify(h.bundle)),
}));

import handler, { GATED_BUNDLE_SLICES, RETIRED_BUNDLE_KEYS } from '../api/query';

const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'org' };
const user = (id: number, role: string, permissions: string[]) => ({ id, organizationId: 'org-1', role, permissions });
const CLIENT = user(5, 'Client', ['request:create']);
const STAFF_NO_WARRANTS = user(6, 'Member', ['user:view:roster']);
const STAFF_WARRANTS = user(7, 'Member', ['user:view:roster', 'warrant:view']);
const ADMIN = user(8, 'Admin', ['admin:access', 'user:view:roster', 'warrant:view']);

const USERS_META = { cap: 10_000, returned: 3, saturated: false, oldestIncludedAt: null };
const WARRANTS_META = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: '2026-09-01T00:00:00Z' };
const REQUESTS_META = { cap: 200, returned: 1, saturated: false, oldestIncludedAt: '2026-09-20T10:00:00Z', oldestIncludedId: 'SR-000001' };
const NOTICES_UP_META = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: '2026-01-01' };
const NOTICES_PAST_META = { cap: 100, returned: 4, saturated: false, oldestIncludedAt: '2026-09-01T00:00:00Z' };
const COUNTS = { open: 1, needs_triage: 1, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 1 };
const ROSTER = [{ id: 5, name: 'Client Five' }, { id: 6, name: 'Member Six' }, { id: 7, name: 'Member Seven' }];
/** A stored settings row pretending to be a sidecar. */
const IMPOSTOR = { cap: 1, returned: 1, saturated: false, oldestIncludedAt: null, planted: true };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
async function read(query: Record<string, string>, as: any) {
    h.user = as;
    const res = mockRes();
    await handler({ method: 'GET', query, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}
const boot = (as: any) => read({ target: 'initial-state' }, as);
const subset = (name: string, as: any) => read({ target: 'state', subset: name }, as);

const noWithheldKeys = (meta: unknown) => {
    for (const k of Object.keys((meta ?? {}) as object)) expect(k).not.toMatch(/withheld|hidden|total|count/i);
};

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.settings = { brandingConfig: { name: 'Org' } };
    h.bundle = {
        users: ROSTER, usersMeta: USERS_META, onDutyCount: 0, dutyMode: 'availability',
        requests: [{ id: 'SR-000001' }], requestCounts: COUNTS, requestsMeta: REQUESTS_META,
        warrants: [{ id: 'w1' }], warrantsMeta: WARRANTS_META,
        brandingConfig: { name: 'Org' },
    };
    h.main = { users: ROSTER, usersMeta: USERS_META, onDutyCount: 0, dutyMode: 'availability', ranks: [] };
    h.warrantsState = { warrants: [{ id: 'w1' }], warrantsMeta: WARRANTS_META };
    h.requestsState = { requests: [{ id: 'SR-000001' }], counts: COUNTS, _meta: REQUESTS_META };
});

describe('the boot bundle — every meta reaches exactly who its list reaches', () => {
    it('Warrants and warrantsMeta are RETIRED bundle keys, gated by no permission (stripped for everyone)', () => {
        expect(GATED_BUNDLE_SLICES.filter(s => s.keys.includes('warrants') || s.keys.includes('warrantsMeta'))).toHaveLength(0);
        expect(RETIRED_BUNDLE_KEYS).toEqual(expect.arrayContaining(['warrants', 'warrantsMeta']));
    });

    it('a staff member gets every list with its meta, untouched — and no warrant board, whatever a reader put there', async () => {
        const res = await boot(STAFF_WARRANTS);
        expect(res.statusCode).toBe(200);
        expect(res.body.users).toHaveLength(3);
        expect(res.body.usersMeta).toEqual(USERS_META);
        expect(res.body).not.toHaveProperty('warrants');
        expect(res.body).not.toHaveProperty('warrantsMeta');
        expect(res.body.requestsMeta).toEqual(REQUESTS_META);
        expect(res.body.requestCounts).toEqual(COUNTS);
        noWithheldKeys(res.body.usersMeta);
    });

    it('a Client gets neither the roster nor its size, and no warrant volume — their own request window stays', async () => {
        const res = await boot(CLIENT);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('users');
        expect(res.body).not.toHaveProperty('usersMeta');
        expect(res.body).not.toHaveProperty('warrants');
        expect(res.body).not.toHaveProperty('warrantsMeta');
        expect(res.body.requestsMeta).toEqual(REQUESTS_META);
    });

    it('staff without warrant:view keep the roster and its meta, and lose warrants and theirs', async () => {
        const res = await boot(STAFF_NO_WARRANTS);
        expect(res.body.usersMeta).toEqual(USERS_META);
        expect(res.body).not.toHaveProperty('warrants');
        expect(res.body).not.toHaveProperty('warrantsMeta');
    });

    it('a non-staff caller loses usersMeta even when `users` is absent (the roster failed, a meta got through)', async () => {
        delete h.bundle.users;
        const res = await boot(CLIENT);
        expect(res.body).not.toHaveProperty('usersMeta');
    });

    it('an orphan meta — no list beside it — is dropped for staff too', async () => {
        delete h.bundle.users;
        delete h.bundle.warrants;
        delete h.bundle.requests;
        const res = await boot(ADMIN);
        expect(res.body).not.toHaveProperty('usersMeta');
        expect(res.body).not.toHaveProperty('warrantsMeta');
        expect(res.body).not.toHaveProperty('requestsMeta');
        expect(res.body).not.toHaveProperty('requestCounts');
    });

    it('the notices ride with the metas of both windows; without the list neither rides, for anyone (2026-10-06)', async () => {
        h.bundle = { ...h.bundle, announcements: [{ id: 'n1' }], noticesUpMeta: NOTICES_UP_META, noticesPastMeta: NOTICES_PAST_META };
        for (const as of [CLIENT, ADMIN]) {
            const res = await boot(as);
            expect(res.body.noticesUpMeta).toEqual(NOTICES_UP_META);
            expect(res.body.noticesPastMeta).toEqual(NOTICES_PAST_META);
        }
        delete h.bundle.announcements;
        for (const as of [CLIENT, ADMIN]) {
            const res = await boot(as);
            expect(res.body).not.toHaveProperty('noticesUpMeta');
            expect(res.body).not.toHaveProperty('noticesPastMeta');
        }
    });

    it('settings rows named after the notice windows ride nowhere on `main` (no list beside them)', async () => {
        h.settings = { ...h.settings, noticesUpMeta: IMPOSTOR, noticesPastMeta: IMPOSTOR };
        const res = await subset('main', ADMIN);
        expect(res.body).not.toHaveProperty('noticesUpMeta');
        expect(res.body).not.toHaveProperty('noticesPastMeta');
    });
});

describe('`main` — the roster and its meta, never a stored stand-in', () => {
    it('staff get `users` + `usersMeta`; a Client gets neither', async () => {
        const staff = await subset('main', STAFF_NO_WARRANTS);
        expect(staff.statusCode).toBe(200);
        expect(staff.body.users).toHaveLength(3);
        expect(staff.body.usersMeta).toEqual(USERS_META);

        const client = await subset('main', CLIENT);
        expect(client.statusCode).toBe(200);
        expect(client.body).not.toHaveProperty('users');
        expect(client.body).not.toHaveProperty('usersMeta');
    });

    it('a settings row named usersMeta cannot shadow the server\'s reading', async () => {
        h.settings = { ...h.settings, usersMeta: IMPOSTOR };
        const res = await subset('main', STAFF_NO_WARRANTS);
        expect(res.body.usersMeta).toEqual(USERS_META);
    });

    it('a failed roster read ships NEITHER key — a settings row named `users` / `usersMeta` does not stand in', async () => {
        h.main = { onDutyCount: 0, dutyMode: 'availability', ranks: [] };
        h.settings = { ...h.settings, users: [{ id: 99, name: 'Planted' }], usersMeta: IMPOSTOR };
        const res = await subset('main', ADMIN);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('users');
        expect(res.body).not.toHaveProperty('usersMeta');
        // The rest of `main` still arrived — a roster failure is not a failed boot.
        expect(res.body.brandingConfig).toEqual({ name: 'Org' });
    });

    it('a roster whose reader sent no meta never pairs with a stored one', async () => {
        h.main = { users: ROSTER, onDutyCount: 0, dutyMode: 'availability', ranks: [] };
        h.settings = { ...h.settings, usersMeta: IMPOSTOR };
        const res = await subset('main', ADMIN);
        expect(res.body.users).toHaveLength(3);
        expect(res.body).not.toHaveProperty('usersMeta');
    });

    it('settings rows named after the OTHER lists\' sidecars ride nowhere on `main` (no list beside them)', async () => {
        h.settings = { ...h.settings, warrantsMeta: IMPOSTOR, requestsMeta: IMPOSTOR, requestCounts: COUNTS };
        const res = await subset('main', ADMIN);
        expect(res.body).not.toHaveProperty('warrantsMeta');
        expect(res.body).not.toHaveProperty('requestsMeta');
        expect(res.body).not.toHaveProperty('requestCounts');
    });
});

describe('the named subsets', () => {
    it('`warrants` is retired: answered in words (410) whoever asks, the old reader never run', async () => {
        for (const who of [STAFF_WARRANTS, STAFF_NO_WARRANTS]) {
            const res = await subset('warrants', who);
            expect(res.statusCode).toBe(410);
            expect(res.body).toEqual({ code: 'SUBSET_RETIRED', message: 'Caution notes are advisories in Intelligence now. Reload to open them.' });
            expect(res.body).not.toHaveProperty('warrantsMeta');
        }
    });

    it('`requests` keeps its own `{ requests, counts, _meta }` (no churn)', async () => {
        const res = await subset('requests', CLIENT);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ requests: [{ id: 'SR-000001' }], counts: COUNTS, _meta: REQUESTS_META });
    });

    it('the admin `settings` subset never carries a stored row posing as a sidecar', async () => {
        h.settings = { ...h.settings, usersMeta: IMPOSTOR, warrantsMeta: IMPOSTOR };
        const res = await subset('settings', ADMIN);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('usersMeta');
        expect(res.body).not.toHaveProperty('warrantsMeta');
        expect(res.body.brandingConfig).toEqual({ name: 'Org' });
    });
});
