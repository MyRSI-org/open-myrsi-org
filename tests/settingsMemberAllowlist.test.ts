import { describe, it, expect, vi, beforeEach } from 'vitest';

// `main` and `subset=settings` carry the placed settings keys alone (lib/settingsKeys.ts MEMBER_VISIBLE_SETTING_KEYS).
// getAllSettings overlays every stored row, so a key nobody placed used to reach every member on `main`, Clients included,
// unless its name looked secret. The real handler (api/query.ts) over a db stand-in; the boot's own assembly (lib/db.ts
// getState) is held in tests/bootHrSliceDegrades.test.ts.

const h = vi.hoisted(() => ({ user: null as any }));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', ownerId: 'owner', slug: 'org' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) b[m] = () => b;
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    isClientCaller: async () => false,
    isClientCallerFailClosed: async () => false,
    placedClientRoleId: async () => 1,
    supabase: sbBuilder(),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getSystemRoles: async () => ({ admin: { id: 4 }, client: { id: 1 } }),
    getActiveTenantNotices: async () => [],
    getBanNotice: async () => null,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    getAllSettings: async () => ({
        brandingConfig: { name: 'Org' },
        themeConfig: { enabled: true },
        setupState: { startedAt: '2026-12-01T00:00:00Z' },
        // Never placed: a future writer's row, or one a hand edit left.
        webhookRelay: { target: 'planted-unplaced' },
        orgNotes: 'planted-note',
        // Server-only: stripSecrets deletes these by name today; the allowlist drops them first.
        systemConfig: { appUrl: 'planted-server' },
        intelSharingConfig: { maxShareableClearance: 3 },
    }),
    getMainState: async () => ({ users: [{ id: 6, name: 'Member Six' }], onDutyCount: 0, dutyMode: 'availability' }),
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }),
}));

import query from '../api/query';

const MEMBER = { id: 6, organizationId: 'org-1', role: 'Admin', roleId: 4, permissions: ['admin:access', 'request:view', 'user:view:roster'], tokensValidFrom: null };

async function read(q: Record<string, string>) {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => { h.user = { ...MEMBER }; });

describe('the settings blob a member receives is its placed keys alone', () => {
    for (const subset of ['main', 'settings']) {
        it(`subset=${subset}: the placed keys ride, an unplaced or server-only key does not`, async () => {
            const res = await read({ target: 'state', subset });
            expect(res.statusCode, JSON.stringify(res.body).slice(0, 300)).toBe(200);
            expect(res.body.brandingConfig).toMatchObject({ name: 'Org' });
            expect(res.body.themeConfig).toEqual({ enabled: true });
            expect(res.body.setupState).toEqual({ startedAt: '2026-12-01T00:00:00Z' });
            for (const k of ['webhookRelay', 'orgNotes', 'systemConfig', 'intelSharingConfig']) expect(res.body).not.toHaveProperty(k);
            expect(JSON.stringify(res.body)).not.toContain('planted');
        });
    }
});
