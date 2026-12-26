import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's answer through the REAL dispatcher (api/services.ts)
// =============================================================================
//   - each support:triage_* write sits on support:triage: without it, 403 and the writer never runs;
//   - the system Client ROLE ID is refused every one of them even when its role holds support:triage (CLIENT_DENIED_ACTIONS),
//     one authz.client_namespace.denied line each, no writer;
//   - The org and the actor are the session's, whatever the payload names.
// The writers' own rules are tests/supportTriage.test.ts's.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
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
vi.mock('../lib/db', async () => ({
    // The harness's stand-in for the system Client ROLE ID check.
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/db/support/triage', async (importOriginal) => {
    const spy = (name: string) => async (...args: unknown[]) => { h.calls.push([name, args]); return { success: true, reportId: 'r', state: 'with_org' }; };
    return {
        ...(await importOriginal<typeof import('../lib/db/support/triage')>()),
        triageMove: spy('triageMove'), triageAnswer: spy('triageAnswer'), triageMerge: spy('triageMerge'), triageDecline: spy('triageDecline'),
    };
});

const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');

const ORG = 'org-1';
const OTHER = 'org-2';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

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

const R1 = '5a000000-0000-4000-8000-000000000001';
const R2 = '5a000000-0000-4000-8000-000000000002';
const CASES: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
    ['support:triage_move', { reportId: R1, lane: 'ours' }, 'triageMove'],
    ['support:triage_answer', { reportId: R1, words: 'Use the button.' }, 'triageAnswer'],
    ['support:triage_decline', { reportId: R1, words: 'Not for us.' }, 'triageDecline'],
    ['support:triage_merge', { reportId: R1, intoId: R2 }, 'triageMerge'],
];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.audits = [];
    h.calls = [];
    perUserActionLimiter._reset();
});

describe('support:triage is needed', () => {
    it.each(CASES)('%s: 403 without it, and the writer never runs', async (action, payload) => {
        h.user = member(['admin:access', 'request:dispatch', 'admin:config:roles']);
        const res = await dispatch(action, payload);
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        expect(h.audits).toEqual([expect.objectContaining({ event: 'authz.permission_denied', action, requiredPerm: 'support:triage' })]);
    });

    it.each(CASES)("%s: with it, the writer runs once, on the session's org and actor whatever the payload names", async (action, payload, writer) => {
        h.user = member(['support:triage']);
        const res = await dispatch(action, { ...payload, organizationId: OTHER, user: { id: 999 }, userId: 999 });
        expect(res.statusCode).toBe(200);
        expect(h.calls.map(([n]) => n)).toEqual([writer]);
        const [org, actor, reportId] = h.calls[0][1] as [string, { id: number }, string];
        expect(org).toBe(ORG);
        // The escalation carries the session's resolved permissions too (the picture goes only where its triager is shown it).
        expect(actor).toEqual(action === 'support:triage_escalate' ? { id: 6, permissions: ['support:triage'] } : { id: 6 });
        expect(reportId).toBe(R1);
    });
});

describe('the Client role id, whatever it holds', () => {
    it('a Client holding support:triage is refused every triage write, one audit line each, no writer', async () => {
        h.user = client(['support:triage']);
        for (const [action, payload] of CASES) {
            const res = await dispatch(action, payload);
            expect(res.statusCode, action).toBe(403);
        }
        expect(h.calls).toEqual([]);
        const denials = h.audits.filter((a) => a.event === 'authz.client_namespace.denied');
        expect(denials.map((a) => a.action)).toEqual(CASES.map(([a]) => a));
    });


    // "Ok with them up voting on issues/bug reports". The two voice actions are a Client's: through the real dispatcher a Client
    // holding nothing reaches each writer as themselves, with no Client denial on the record.

    it('a report id that is not one is a 400, and no writer runs', async () => {
        h.user = member(['support:triage']);
        const res = await dispatch('support:triage_answer', { reportId: 'not-an-id', words: 'x' });
        expect(res.statusCode).toBe(400);
        expect(h.calls).toEqual([]);
    });
});
