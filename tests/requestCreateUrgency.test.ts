// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// Through the real dispatcher (api/services.ts) and the real request handlers; the db layer is a recorder.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    filed: [] as Array<{ door: string; newRequest: unknown }>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => ({ messageId: 'm' })) }));
const member = { id: 5, organizationId: ORG, roleId: 2, permissions: ['request:create', 'request:create_adhoc'], role: 'Member', tokensValidFrom: null, discordId: null, auth_user_id: null };
vi.mock('../lib/db', () => ({
    ADMIN_ROLE_TIER: 4,
    supabase: { from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [], error: null }) }) }) }) },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => member,
    getUserByAuthId: async () => member,
    liveMemberDiscordId: async () => null,
    resolveActingUser: async (u: unknown) => u,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: 20, graceUntil: null }),
    commsUnitLeadCovers: async () => false,
    getOrgTenantUrl: async () => null,
    // The one path to the insert and the filing lease: a call here IS a filing.
    createServiceRequest: async (newRequest: { urgency?: string }, _u: number, _o: string, door: string) => {
        h.filed.push({ door, newRequest });
        return { id: 'REQ-1', serviceType: 'Rescue', urgency: newRequest.urgency };
    },
    createAdHocServiceRequest: async (newRequest: { urgency?: string }, _u: number, _o: string, door: string) => {
        h.filed.push({ door, newRequest });
        return { id: 'REQ-2', serviceType: 'Rescue', urgency: newRequest.urgency };
    },
}));

const services = await import('../api/services');
const { refreshLogLevel } = await import('../lib/log');
const { URGENCY_REQUIRED_WORDS } = await import('../api/actions/requests');

const post = async (action: string, newRequest: Record<string, unknown>) => {
    const res = mockRes();
    await services.default({ method: 'POST', body: { action, payload: { newRequest } }, headers: { cookie: 'myrsi_session=tok' } } as never, res);
    return { status: res.statusCode, body: res.body };
};

beforeEach(() => {
    services.perUserActionLimiter.prune(Number.MAX_SAFE_INTEGER);
    h.filed = [];
});

/** Every error line the logger writes while `run` runs (the level opened to error for the call). */
async function errorLinesDuring(run: () => Promise<unknown>): Promise<string[]> {
    const lines: string[] = [];
    const level = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'error';
    refreshLogLevel();
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; });
    try {
        await run();
    } finally {
        spy.mockRestore();
        process.env.LOG_LEVEL = level;
        refreshLogLevel();
    }
    return lines;
}

describe.each(['request:create', 'request:create_adhoc'])('%s: the urgency is one of the four words', (action) => {
    it('no urgency answers 400 in words, files nothing and logs no error', async () => {
        let r = { status: 0, body: undefined as any };
        const lines = await errorLinesDuring(async () => { r = await post(action, { serviceType: 'Rescue', location: 'Stanton' }); });
        expect(r.status).toBe(400);
        expect(r.body.message).toBe(URGENCY_REQUIRED_WORDS);
        expect(URGENCY_REQUIRED_WORDS).toBe('Choose how urgent this is: Low, Medium, High or Critical.');
        expect(h.filed).toEqual([]);
        expect(lines).toEqual([]);
    });

    it.each(['Urgent', '', 'high', 3, null])('urgency %j answers 400 in words and files nothing', async (urgency) => {
        const r = await post(action, { serviceType: 'Rescue', urgency });
        expect(r.status).toBe(400);
        expect(r.body.message).toBe(URGENCY_REQUIRED_WORDS);
        expect(h.filed).toEqual([]);
    });

    it.each(['Low', 'Medium', 'High', 'Critical'])('%s files as today', async (urgency) => {
        const r = await post(action, { serviceType: 'Rescue', urgency });
        expect(r.status).toBe(200);
        expect(h.filed).toHaveLength(1);
        expect(h.filed[0].newRequest).toMatchObject({ urgency });
        expect(h.filed[0].door).toBe('logged_by_member');
    });
});
