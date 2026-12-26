import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// VIP's two writers (VIP back beside the reputation band as a hand-set flag). The service-role client bypasses RLS, so
// the writer's own predicates are the boundary: the target is read and written in the caller's org only, and the flag
// goes on a Client (the org's system Client ROLE ID) only. A member, another org's user or a missing id is never written.
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Force the next query against this table to resolve with an error. */
        errorOn: null as null | { table: string; error: { code?: string; message?: string } },
        /** Tables an UPDATE actually touched, for asserting scope. */
        updates: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' = 'select';
        let payload: Record<string, unknown> = {};

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([c, v]) => (v === null ? r[c] == null : String(r[c]) === String(v))));

        const settle = (): { data: Array<Record<string, unknown>> | null; error: unknown } => {
            if (state.errorOn && state.errorOn.table === table) {
                const { error } = state.errorOn;
                state.errorOn = null;
                return { data: null, error };
            }
            if (verb === 'update') {
                const rows = matched();
                if (rows.length) state.updates.push({ table, payload, preds: [...preds] });
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows.map(r => ({ ...r })), error: null };
            }
            return { data: matched().map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: () => { verb = 'insert'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            is: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            in: () => builder, or: () => builder, ilike: () => builder,
            order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data?.[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data?.[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    return {
        state,
        common: {
            supabase: { from: (t: string) => makeBuilder(t) },
            handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
            broadcastToOrg: vi.fn(),
            getSystemRoles: vi.fn(async () => []),
            // Real shape: swallow the error and hand back the fallback.
            safeFetch: async (q: PromiseLike<{ data: unknown; error: unknown }>, fallback: unknown) => {
                const { data, error } = await q;
                return error ? fallback : (data ?? fallback);
            },
        },
    };
});

vi.mock('../lib/db/common.js', () => h.common);
vi.mock('../lib/db/organizations.js', () => ({
    updateOrgMemberCount: vi.fn(async () => undefined),
    canAddMember: vi.fn(async () => true),
    calculateMemberCount: vi.fn(async () => 0),
    getTierLimits: vi.fn(async () => ({})),
}));
vi.mock('../lib/discord.js', () => ({
    getDiscordMember: vi.fn(async () => null),
    pushDiscordRolesForUser: vi.fn(async () => undefined),
    getDiscordUserById: vi.fn(async () => null),
    buildGlobalAvatarUrl: vi.fn(() => null),
}));

const { toggleUserVipStatus, bulkSetUsersVip } = await import('../lib/db/users');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const CLIENT_ROLE = 5;
const MEMBER_ROLE = 3;
const CLIENT = 7;
const MEMBER = 8;
const FOREIGN_CLIENT = 9;

beforeEach(() => {
    h.state.errorOn = null;
    h.state.updates = [];
    h.common.getSystemRoles.mockImplementation((async () => ({ client: { id: CLIENT_ROLE } })) as never);
    h.state.rows = {
        users: [
            { id: CLIENT, organization_id: ORG, role_id: CLIENT_ROLE, is_vip: false },
            { id: MEMBER, organization_id: ORG, role_id: MEMBER_ROLE, is_vip: false },
            // Another tenant's Client: the same numeric id space, so org scope is the only thing between them.
            { id: FOREIGN_CLIENT, organization_id: OTHER_ORG, role_id: CLIENT_ROLE, is_vip: false },
        ],
    };
});

const row = (id: number) => h.state.rows.users.find((r) => r.id === id)!;

describe('toggleUserVipStatus', () => {
    it('flips a Client in the caller’s org, and says what it is now', async () => {
        expect(await toggleUserVipStatus(CLIENT, ORG)).toEqual({ isVip: true });
        expect(row(CLIENT).is_vip).toBe(true);
        expect(h.state.updates).toHaveLength(1);
        expect(h.state.updates[0].preds).toContainEqual(['organization_id', ORG]);
        expect(await toggleUserVipStatus(CLIENT, ORG)).toEqual({ isVip: false });
    });

    it('refuses a member: VIP is a Client’s flag', async () => {
        await expect(toggleUserVipStatus(MEMBER, ORG)).rejects.toMatchObject({ code: 'NOT_A_CLIENT' });
        expect(row(MEMBER).is_vip).toBe(false);
        expect(h.state.updates).toEqual([]);
    });

    it('refuses another org’s user as not found, and writes nothing there', async () => {
        await expect(toggleUserVipStatus(FOREIGN_CLIENT, ORG)).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
        expect(row(FOREIGN_CLIENT).is_vip).toBe(false);
        expect(h.state.updates).toEqual([]);
    });

    it('fails closed without an org', async () => {
        await expect(toggleUserVipStatus(CLIENT, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.state.updates).toEqual([]);
    });
});

describe('bulkSetUsersVip', () => {
    it('sets the Clients of this org only; members and other orgs’ users are skipped', async () => {
        const res = await bulkSetUsersVip([CLIENT, MEMBER, FOREIGN_CLIENT], true, ORG);
        expect(res).toEqual({ updated: 1, total: 3, skipped: 2 });
        expect(row(CLIENT).is_vip).toBe(true);
        expect(row(MEMBER).is_vip).toBe(false);
        expect(row(FOREIGN_CLIENT).is_vip).toBe(false);
        expect(h.state.updates.every((u) => u.preds.some(([c, v]) => c === 'organization_id' && v === ORG))).toBe(true);
    });

    it('sets to the value asked, and a Client already there is a no-op', async () => {
        row(CLIENT).is_vip = true;
        expect(await bulkSetUsersVip([CLIENT], true, ORG)).toEqual({ updated: 0, total: 1, skipped: 1 });
        expect(await bulkSetUsersVip([CLIENT], false, ORG)).toEqual({ updated: 1, total: 1, skipped: 0 });
        expect(row(CLIENT).is_vip).toBe(false);
    });

    it('fails closed without an org', async () => {
        await expect(bulkSetUsersVip([CLIENT], true, '')).rejects.toThrow(/organizationId is required/);
        expect(h.state.updates).toEqual([]);
    });
});
