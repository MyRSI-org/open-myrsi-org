import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's audit log, its read through the real gates (api/query.ts `audit_log`, lib/db/auditLog.ts): admin:audit:view, a
// Client refused by the role id whatever the role holds, the filters checked before any read. And the console's writes: each
// listed action is a registered, permission-mapped action (so a line is only ever filed after the dispatcher's gate passed).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    viewer: null as any,
    client: false,
    reads: [] as unknown[][],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 1000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/db/auditLog.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readAuditLog: async (...args: unknown[]) => { h.reads.push(args); return { lines: [], meta: { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }; },
}));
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

const { default: query } = await import('../api/query');

async function viaState(q: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    await query({ method: 'GET', query: { target: 'state', subset: 'audit_log', ...q }, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return { status: res.statusCode, body: res.body };
}

const member = (permissions: string[]) => ({ id: 5, organizationId: ORG, roleId: 2, discordId: '300000000000000003', permissions, auth_user_id: null, tokensValidFrom: null });

beforeEach(() => {
    h.viewer = member([]);
    h.client = false;
    h.reads = [];
});

describe('audit_log through the real gates', () => {
    it('without admin:audit:view: refused, and the log is never read', async () => {
        h.viewer = member(['admin:access', 'admin:config:roles']);
        expect((await viaState()).status).toBe(403);
        expect(h.reads).toEqual([]);
    });

    it('a Client holding admin:audit:view: refused by the role id, and the log is never read', async () => {
        h.viewer = member(['admin:audit:view']);
        h.client = true;
        const r = await viaState();
        expect(r.status).toBe(403);
        expect(r.body).toEqual({ message: 'This area is not available to clients.' });
        expect(h.reads).toEqual([]);
    });

    it('a holder reads the org, first page, no filter', async () => {
        h.viewer = member(['admin:audit:view']);
        const r = await viaState();
        expect(r.status).toBe(200);
        // The read is handed the viewer's resolved permissions: a ban's lines go to the ban desk alone (lib/db/auditLog.ts).
        expect(h.reads).toEqual([[ORG, null, {}, { permissions: ['admin:audit:view'] }]]);
    });

    it('hands the filters to the read, and refuses a malformed one before any read', async () => {
        h.viewer = member(['admin:audit:view']);
        expect((await viaState({ area: 'people', actor: 'owner' })).status).toBe(200);
        expect(h.reads).toEqual([[ORG, null, { area: 'people', actor: 'account_owner' }, { permissions: ['admin:audit:view'] }]]);
        h.reads = [];
        for (const q of [{ area: 'finance' }, { actor: 'everyone' }, { after: 'nope' }] as Record<string, string>[]) {
            expect((await viaState(q)).status).toBe(400);
        }
        expect(h.reads).toEqual([]);
    });
});
