import { describe, it, expect, vi, beforeEach } from 'vitest';
import { permissionSatisfied } from '../lib/permissionImplications';

// The Intelligence read gate at the handler (api/query.ts handleState), held by BEHAVIOUR for every one of the fourteen
// subsets.
//   - admin:access reads no Intelligence, whatever else a seeded Dispatcher holds: a 403 and no reader runs.
//   - each subset answers its OWN permission only: a member holding every other Intelligence-side permission, but none that
//     satisfies the subset's, is refused (403) before any reader runs;
//   - the reads' clock is the server's: a ?now= in the request never reaches a reader.
// The harness is retiredSubsets.test.ts's (the same mocks of the auth, the org and every reader).

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    intelOn: true,
    asked: [] as Array<{ fn: string; reader?: unknown; args?: unknown[] }>,
    answer: 'found' as 'found' | 'missing',
    getStateCalls: 0,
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
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/maintenanceAdmin', () => ({ passesMaintenance: async () => false }));
vi.mock('../lib/db', () => ({
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    getAllSettings: async () => ({}),
    getSystemRoles: async () => ({ client: { id: 1 }, admin: { id: 4 } }),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isModuleOn: async (_oid: string, key: string) => (key === 'intel' ? h.intelOn : true),
    isGovernmentEnabled: async () => true,
    getState: async () => { h.getStateCalls++; return {}; },
}));

const record = (fn: string) => (...args: unknown[]) => {
    h.asked.push({ fn, reader: args[1], args });
    return h.answer === 'missing' ? null : { found: fn };
};
vi.mock('../lib/db/intel/reads/index', () => ({
    readIntelIndex: async (...a: unknown[]) => { record('readIntelIndex')(...a); return { intelIndex: [], intelIndexMeta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, intelIndexNext: null, intelIndexCounts: {}, intelIndexFigures: {}, intelIndexAbove: 0 }; },
}));
vi.mock('../lib/db/intel/reads/subject', () => ({
    readSubjectFile: async (...a: unknown[]) => record('readSubjectFile')(...a),
    readPeek: async (...a: unknown[]) => record('readPeek')(...a),
    readSubjectSightFor: async (...a: unknown[]) => record('readSubjectSightFor')(...a),
}));
vi.mock('../lib/db/intel/reads/records', () => ({
    readSubjectRecordsPage: async (...a: unknown[]) => { record('readSubjectRecordsPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readRecord: async (...a: unknown[]) => record('readRecord')(...a),
    readQueuePage: async (...a: unknown[]) => { record('readQueuePage')(...a); return { rows: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readQueueCount: async (...a: unknown[]) => { record('readQueueCount')(...a); return 4; },
    readMyWaitingQuestions: async (...a: unknown[]) => { record('readMyWaitingQuestions')(...a); return { questions: [], cut: false }; },
    readMyReportsPage: async (...a: unknown[]) => { record('readMyReportsPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
}));
vi.mock('../lib/db/intel/reads/advisories', () => ({
    readAdvisoriesPage: async (...a: unknown[]) => { record('readAdvisoriesPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readAdvisoryNotes: async (...a: unknown[]) => record('readAdvisoryNotes')(...a),
}));
vi.mock('../lib/db/intel/reads/bulletins', () => ({
    readBulletinsPage: async (...a: unknown[]) => { record('readBulletinsPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
}));
vi.mock('../lib/db/intel/reads/tasks', () => ({
    readTasksPage: async (...a: unknown[]) => { record('readTasksPage')(...a); return { rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
    readOpenEyes: async (...a: unknown[]) => { record('readOpenEyes')(...a); return { rows: [], cut: false, next: null }; },
}));
vi.mock('../lib/db/intel/reads/associates', () => ({
    readSubjectAssociates: async (...a: unknown[]) => { const r = record('readSubjectAssociates')(...a); return r && { rows: [], next: null, total: 0, withheld: 0 }; },
}));
vi.mock('../lib/db/intel/reads/sources', () => ({
    readSources: async (...a: unknown[]) => { record('readSources')(...a); return { rows: [], meta: { cap: 500, returned: 0, saturated: false, oldestIncludedAt: null } }; },
    readFeeds: async (...a: unknown[]) => { record('readFeeds')(...a); return { rows: [], meta: { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null } }; },
}));
vi.mock('../lib/db/intel/reads/bulletinKey', () => ({
    readBulletinKeyCeiling: async (...a: unknown[]) => { record('readBulletinKeyCeiling')(...a); return null; },
}));
vi.mock('../lib/db/intel/reads/watch', () => ({
    readWatchBoard: async (...a: unknown[]) => { record('readWatchBoard')(...a); return { watching: [], needsYou: null }; },
}));
vi.mock('../lib/db/intel/reads/places', () => ({
    readPlaceCounts: async (...a: unknown[]) => { record('readPlaceCounts')(...a); return []; },
}));

vi.mock('../lib/db/requestCaution', () => ({
    CLIENT_WORDS_MAX: 100,
    readClientWords: async (...a: unknown[]) => { record('readClientWords')(...a); return { 42: 'watch' }; },
}));

import handler, { INTEL_SUBSETS, SUBSET_REQUIRED_PERMISSION } from '../api/query';

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
const member = (permissions: string[], over: Record<string, unknown> = {}) => ({ id: 6, organizationId: 'org-1', roleId: 2, role: 'Member', permissions, auth_user_id: 'u6', ...over });
const UUID = '5ab1ec70-0000-4000-8000-000000000c01';

async function read(user: any, query: Record<string, unknown>) {
    h.ctx = TENANT; h.decoded = { userId: user.id }; h.user = user;
    const res = mockRes();
    await handler({ method: 'GET', query: { target: 'state', ...query }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.intelOn = true; h.asked = []; h.answer = 'found'; h.getStateCalls = 0;
});

/** Every permission an Intelligence screen or a Dispatcher could hold beside the subset's own. */
const BESIDE = ['intel:view', 'intel:verify', 'intel:manage', 'warrant:view', 'warrant:create', 'warrant:manage', 'admin:access',
    'request:dispatch', 'request:triage', 'operations:view', 'hr:view', 'alliance:view', 'admin:config:clearance'];

describe('admin:access reads no Intelligence subset, whatever else a Dispatcher holds', () => {
    it.each([...INTEL_SUBSETS])('%s: 403, no reader runs', async (subset) => {
        const res = await read(member(['admin:access', 'request:dispatch', 'request:triage', 'warrant:view', 'operations:view', 'hr:view']), { subset, id: UUID });
        expect(res.statusCode).toBe(403);
        expect(h.asked).toEqual([]);
    });
});

describe('each subset answers its own permission only (the map, by behaviour)', () => {
    it.each([...INTEL_SUBSETS])('%s: every other permission, none satisfying its own, is a 403 and no reader runs', async (subset) => {
        const own = SUBSET_REQUIRED_PERMISSION[subset];
        expect(own, subset).toMatch(/^intel:/);
        const others = BESIDE.filter((p) => !permissionSatisfied([p], own));
        expect(others.length).toBeGreaterThan(0);
        const res = await read(member(others), { subset, id: UUID });
        expect(res.statusCode, subset).toBe(403);
        expect(h.asked).toEqual([]);
    });
    it.each([...INTEL_SUBSETS])('%s: its own permission opens it (the reader runs)', async (subset) => {
        const own = SUBSET_REQUIRED_PERMISSION[subset];
        const res = await read(member([own]), { subset, id: UUID });
        expect(res.statusCode, subset).not.toBe(403);
        expect(h.asked.length, subset).toBeGreaterThan(0);
    });
});

describe("The reads' clock is the server's, never a query value", () => {
    it('a ?now= in the request never reaches a reader', async () => {
        const far = '2099-01-01T00:00:00.000Z';
        const V = member(['intel:view']);
        await read(V, { subset: 'intel_subject', id: UUID, now: far });
        await read(V, { subset: 'intel_peek', id: UUID, now: far });
        await read(V, { subset: 'intel_bulletins', now: far });
        await read(V, { subset: 'intel_watch_board', now: far });
        expect(h.asked.map((a) => a.fn)).toEqual(['readSubjectFile', 'readPeek', 'readBulletinsPage', 'readWatchBoard']);
        const nows = [h.asked[0].args?.[3], h.asked[1].args?.[3], (h.asked[2].args?.[2] as { now?: string }).now, h.asked[3].args?.[3]];
        for (const n of nows) {
            expect(typeof n).toBe('string');
            expect(Math.abs(Date.parse(n as string) - Date.now())).toBeLessThan(60_000);
        }
    });
});

describe('intel_client_words: the console register’s word per client', () => {
    it('answers intel:view alone (admin:access and the request board read nothing) and is a Client-denied, switch-gated read', async () => {
        expect((await read(member(['admin:access', 'request:dispatch', 'admin:view:clients']), { subset: 'intel_client_words', ids: '42' })).statusCode).toBe(403);
        expect(h.asked).toEqual([]);
        expect((await read(member(['intel:view'], { roleId: 1 }), { subset: 'intel_client_words', ids: '42' })).statusCode).toBe(403);
        h.intelOn = false;
        expect((await read(member(['intel:view']), { subset: 'intel_client_words', ids: '42' })).statusCode).toBe(403);
        expect(h.asked).toEqual([]);
        h.intelOn = true;
        const ok = await read(member(['intel:view']), { subset: 'intel_client_words', ids: '42,7' });
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toMatchObject({ intelClientWords: { 42: 'watch' } });
        expect(h.asked[0].args?.[1]).toEqual([42, 7]);
    });

    it.each([['nothing', undefined], ['empty', ''], ['a word', 'abc'], ['a zero', '0'], ['a gap', '1,,2'], ['a negative', '-1'], ['repeated', ['1', '2']],
        ['past the cap', Array.from({ length: 101 }, (_, i) => String(i + 1)).join(',')]])('ids that are %s: a 400, no reader runs', async (_l, ids) => {
        const res = await read(member(['intel:view']), { subset: 'intel_client_words', ...(ids === undefined ? {} : { ids }) });
        expect(res.statusCode).toBe(400);
        expect(h.asked).toEqual([]);
    });
});

describe('intel_my_reports: a filer reads what came of their own reports', () => {
    it('a Client, a member who files nothing, and the switch off are refused before any read; a filer is read as themselves', async () => {
        expect((await read(member(['intel:create'], { roleId: 1 }), { subset: 'intel_my_reports' })).statusCode).toBe(403);
        expect((await read(member(['operations:view']), { subset: 'intel_my_reports' })).statusCode).toBe(403);
        h.intelOn = false;
        expect((await read(member(['intel:create']), { subset: 'intel_my_reports' })).statusCode).toBe(403);
        h.intelOn = true;
        expect((await read(member(['intel:create']), { subset: 'intel_my_reports', before: 'not a cursor' })).statusCode).toBe(400);
        expect((await read(member(['intel:create']), { subset: 'intel_my_reports', limit: '9999' })).statusCode).toBe(400);
        expect(h.asked).toEqual([]);
        // Whose reports is never the request's to say.
        const ok = await read(member(['intel:create']), { subset: 'intel_my_reports', limit: '50', userId: '7', createdById: '7' });
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toEqual({ intelMyReports: [], intelMyReportsMeta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, intelMyReportsNext: null });
        expect(h.asked.map((c) => c.fn)).toEqual(['readMyReportsPage']);
        expect(h.asked[0].args?.[0]).toBe('org-1');
        expect(h.asked[0].args?.[1]).toMatchObject({ id: 6 });
        expect(h.asked[0].args?.[2]).toEqual({ before: null, limit: 50 });
    });
});

describe('the MDT look-up and its suggestions (Dispatch, 2026-10-19): the Index search, on the Index gate', () => {
    it('a Client and a reader without intel:view read nothing; a reader reaches the Index as themselves, the words as typed', async () => {
        const { encodeIndexCursor } = await import('../lib/intelReads');
        const cursor = encodeIndexCursor({ rank: 1, last: null, id: UUID });
        const asks = [
            { subset: 'intel_index', q: 'ghost', limit: '100' },
            { subset: 'intel_index', q: 'ghost', limit: '100', after: cursor },
            { subset: 'intel_index', q: 'gh', limit: '25' },
        ];
        for (const query of asks) {
            // A Client holding intel:view is refused by the Client role id; a dispatcher who may log but not read, by the gate.
            expect((await read(member(['intel:view', 'intel:create'], { roleId: 1 }), query)).statusCode).toBe(403);
            expect((await read(member(['request:dispatch', 'request:triage', 'intel:create', 'admin:access']), query)).statusCode).toBe(403);
            expect(h.asked).toEqual([]);
        }
        const ok = await read(member(['intel:view', 'request:dispatch']), asks[1]);
        expect(ok.statusCode).toBe(200);
        expect(h.asked.map((a) => a.fn)).toEqual(['readIntelIndex']);
        expect(h.asked[0].args?.[0]).toBe('org-1');
        expect(h.asked[0].args?.[2]).toMatchObject({ filters: expect.objectContaining({ q: 'ghost' }), limit: 100, after: cursor });
    });
});
