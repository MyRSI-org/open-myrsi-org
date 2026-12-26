// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The two reads through api/query.ts's real gates (support_mine, support_report)
// =============================================================================
// Neither is in the three maps: any member reads them, a Client included, and the readers decide whose rows
// (tests/supportMine.test.ts). Here: the gates let a Client through, the handler hands the reader the viewer from the
// session (never a query parameter), shape-checks the cursor and the id before any read, and answers the reader's null
// as the ONE 404.

const ORG = '11111111-1111-4111-8111-111111111111';
const REPORT = '5a000000-0000-4000-8000-000000000001';
const h = vi.hoisted(() => ({ viewer: null as any, client: false, mine: [] as unknown[], detail: [] as unknown[], lanes: [] as unknown[], found: true }));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 1000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/db', () => new Proxy({
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.viewer,
    findActiveBan: async () => null,
    resolveActingUser: async (u: unknown) => u,
    isClientCaller: async () => h.client,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
} as Record<string, unknown>, {
    get(target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key in target) return target[key];
        return async () => ({});
    },
    has: () => true,
}));
vi.mock('../lib/db/support/mine', () => ({
    readMyReports: async (...args: unknown[]) => { h.mine.push(args); return { supportMine: [], supportMineMeta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null }, supportMineNext: null }; },
}));
vi.mock('../lib/db/support/detail', () => ({
    readSupportReport: async (...args: unknown[]) => { h.detail.push(args); return h.found ? { id: REPORT } : null; },
}));

vi.mock('../lib/db/support/queue', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/support/queue')>()),
    readTriageLanes: async (...args: unknown[]) => { h.lanes.push(args); return { supportTriage: {} }; },
}));

const { default: query, assertSubsetReadable } = await import('../api/query');
const { encodeKeyset } = await import('../lib/intelReads');

const CTX = { type: 'TENANT' as const, organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
async function viaState(params: Record<string, string>): Promise<{ status: number; body: unknown }> {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    await query({ method: 'GET', query: { target: 'state', ...params }, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return { status: res.statusCode, body: res.body };
}
const member = (permissions: string[]) => ({ id: 5, organizationId: ORG, roleId: 7, discordId: '300000000000000003', permissions, auth_user_id: null, tokensValidFrom: null });

beforeEach(() => {
    h.viewer = member([]);
    h.client = false;
    h.mine = [];
    h.detail = [];
    h.lanes = [];
    h.found = true;
});

describe('the gates: no permission, no switch, a Client through', () => {
    it('a Client with no permission passes both gates', async () => {
        h.client = true;
        expect(await assertSubsetReadable(CTX, h.viewer, 'support_mine')).toBeNull();
        expect(await assertSubsetReadable(CTX, h.viewer, 'support_report')).toBeNull();
    });
});

describe('support_mine', () => {
    it("a Client reads it, the reader handed the session's member and no other", async () => {
        h.client = true;
        const r = await viaState({ subset: 'support_mine', userId: '99', reporterId: '99' });
        expect(r.status).toBe(200);
        expect(h.mine).toEqual([[ORG, 5, { after: null }]]);
    });

    it('a cursor that is not one of ours is a 400 before any read', async () => {
        expect((await viaState({ subset: 'support_mine', after: 'not-a-cursor!' })).status).toBe(400);
        expect(h.mine).toEqual([]);
        const after = encodeKeyset({ at: '2026-11-08T12:00:00.000Z', id: REPORT });
        expect((await viaState({ subset: 'support_mine', after })).status).toBe(200);
        expect(h.mine).toEqual([[ORG, 5, { after }]]);
    });
});

describe('support_report', () => {
    it('an id that is not a uuid is a 400 before any read', async () => {
        expect((await viaState({ subset: 'support_report', id: '12' })).status).toBe(400);
        expect(h.detail).toEqual([]);
    });

    it("the reader's null is the ONE not found; a report is a 200", async () => {
        h.found = false;
        expect(await viaState({ subset: 'support_report', id: REPORT })).toEqual({ status: 404, body: { message: 'Report not found' } });
        h.found = true;
        h.viewer = member(['support:triage']);
        expect((await viaState({ subset: 'support_report', id: REPORT })).status).toBe(200);
        expect(h.detail[1]).toEqual([ORG, { id: 5, roleId: 7, permissions: ['support:triage'] }, REPORT]);
    });
});

describe('support_triage: support:triage, never the Client role id, no switch', () => {
    it('a member without support:triage is refused; with it, read; a Client holding it is refused by the role id', async () => {
        expect(await assertSubsetReadable(CTX, member(['admin:access', 'request:dispatch']), 'support_triage')).not.toBeNull();
        expect(await assertSubsetReadable(CTX, member(['support:triage']), 'support_triage')).toBeNull();
        h.client = true;
        expect(await assertSubsetReadable(CTX, member(['support:triage']), 'support_triage')).not.toBeNull();
    });

    it('No lane reads the three lanes; a bad lane or a cursor without a lane is a 400 before any read', async () => {
        h.viewer = member(['support:triage']);
        expect((await viaState({ subset: 'support_triage' })).status).toBe(200);
        // The reader is handed the triager (their id and permissions): the escalate tick follows the picture's screen rule.
        expect(h.lanes).toEqual([[ORG, { lane: null, after: null }, { id: 5, roleId: 7, permissions: ['support:triage'] }]]);
        const after = encodeKeyset({ at: '2026-11-08T12:00:00.000Z', id: REPORT });
        expect((await viaState({ subset: 'support_triage', lane: 'app', after })).status).toBe(200);
        expect(h.lanes[1]).toEqual([ORG, { lane: 'app', after }, { id: 5, roleId: 7, permissions: ['support:triage'] }]);
        h.lanes = [];
        expect((await viaState({ subset: 'support_triage', lane: 'billing' })).status).toBe(400);
        expect((await viaState({ subset: 'support_triage', after })).status).toBe(400);
        expect((await viaState({ subset: 'support_triage', lane: 'ours', after: 'not-a-cursor!' })).status).toBe(400);
        expect(h.lanes).toEqual([]);
    });
});
