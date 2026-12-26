// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `changelog_credits` through api/query.ts's real gates. No permission (every member reads the changelog), no module switch, and
// refused to a Client by the system Client ROLE ID (SUBSET_DENIED_TO_CLIENTS) before the reader runs; the reader is handed the
// session's member, never a parameter (and refuses a Client itself, tests/changelogCredits.test.ts).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ viewer: null as any, client: false, reads: [] as unknown[] }));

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
vi.mock('../lib/db/support/credits', () => ({
    readChangelogCredits: async (...args: unknown[]) => { h.reads.push(args); return { changelogCredits: [] }; },
}));

const { default: query, assertSubsetReadable } = await import('../api/query');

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
    h.reads = [];
});

describe('changelog_credits', () => {
    it('a member with no permission reads it, the reader handed the session\'s member and no other', async () => {
        expect(await assertSubsetReadable(CTX, h.viewer, 'changelog_credits')).toBeNull();
        const r = await viaState({ subset: 'changelog_credits', userId: '99', id: '99' });
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ changelogCredits: [] });
        expect(h.reads).toEqual([[ORG, { id: 5, roleId: 7 }]]);
    });

    it('a Client, by the role id, is refused before the reader runs, whatever they hold', async () => {
        h.client = true;
        h.viewer = member(['support:triage', 'admin:access']);
        expect(await assertSubsetReadable(CTX, h.viewer, 'changelog_credits')).not.toBeNull();
        const r = await viaState({ subset: 'changelog_credits' });
        expect(r.status).toBe(403);
        expect(h.reads).toEqual([]);
    });
});
