import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { seedRolesOrg, ROLE } from './fixtures/rolesEditorOrg';

// =============================================================================
// promoteUserToMember moves a CLIENT to Member, and nothing else
// =============================================================================
// The guard is on the TARGET, by system role id: a Client is promoted; a member already on
// the Member role is a no-op success; anyone else is refused before anything is written or
// counted. The handler has no actor-tier check (the HR case file's approval runs it for HR
// roles below Member tier). Behavioural: the real function against the row-store fake of the
// service client, seeded with tests/fixtures/rolesEditorOrg.ts.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    capChecks: 0,
    /** The tier's limit (getTierLimits, and the promote's promoteCapOf); the capped promote counts the store live. */
    capMax: null as number | null,
    rpc: null as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
    rpcCalls: [] as Record<string, unknown>[],
    /** promoteCapOf's refusal before any count (a paid tier whose subscription is not usable), when set. */
    capRefusal: null as Error | null,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => h.rpc(fn, args) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: unknown) => { h.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    promoteCapOf: async () => { h.capChecks++; if (h.capRefusal) throw h.capRefusal; return { limit: h.capMax, tier: 'free' }; },
    updateOrgMemberCount: async () => undefined,
    getTierLimits: async () => ({ max: h.capMax }),
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    pushDiscordRolesForUser: () => Promise.resolve(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { adminActions } = await import('../api/actions/admin');
const { promoteUserToMember, bulkPromoteUsersToMember } = await import('../lib/db/users');
const { SecurityDenial } = await import('../lib/errors');
const { cappedPromoteRpc } = await import('./fixtures/cappedPromoteRpc');

// getSystemRoles caches per org, so every case gets a fresh org id.
let n = 0;
let ORG = '';
let store: RowStore;
beforeEach(() => {
    ORG = `org-promote-${++n}`;
    store = makeRowStore();
    seedRolesOrg(store, ORG);
    h.store = store as unknown as typeof h.store;
    h.broadcasts = [];
    h.capChecks = 0;
    h.capMax = null;
    h.capRefusal = null;
    h.rpcCalls = [];
    h.rpc = cappedPromoteRpc(() => store.tables as Record<string, Record<string, unknown>[]>, { calls: h.rpcCalls });
});

const roleOf = (userId: number) => store.tables.users.find((u) => u.id === userId)?.role_id;
const userWrites = () => store.writes().filter((c) => c.table === 'users');

describe('promoteUserToMember — the target decides', () => {
    it('a Client becomes a Member, and their browser is told', async () => {
        await promoteUserToMember(101, ORG);
        expect(roleOf(101)).toBe(ROLE.member);
        expect(h.capChecks).toBe(1);
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'user_update', payload: { userId: 101 } }]);
    });

    it('a member already on the Member role is a no-op success: nothing written, counted or sent', async () => {
        h.capMax = 0; // a full plan must not refuse a promotion that changes nothing
        await expect(promoteUserToMember(111, ORG)).resolves.toBeUndefined();
        expect(roleOf(111)).toBe(ROLE.member);
        expect(userWrites()).toEqual([]);
        expect(h.rpcCalls).toEqual([]);
        expect(h.capChecks).toBe(0);
        expect(h.broadcasts).toEqual([]);
    });

    it.each([
        ['the Admin role', 131, ROLE.admin],
        ['the Dispatcher role', 121, ROLE.dispatcher],
        ['a custom role', 201, ROLE.recruiters],
    ])('a member on %s is refused and keeps their role', async (_label, userId, roleId) => {
        await expect(promoteUserToMember(userId, ORG)).rejects.toThrow('Only a client can be promoted to member.');
        expect(roleOf(userId)).toBe(roleId);
        expect(userWrites()).toEqual([]);
        expect(h.capChecks).toBe(0);
        expect(h.broadcasts).toEqual([]);
    });

    it('a member with no role is refused too', async () => {
        store.tables.users.push({ id: 150, organization_id: ORG, role_id: null, name: 'x', display_name: null, deleted_at: null });
        await expect(promoteUserToMember(150, ORG)).rejects.toThrow('Only a client can be promoted to member.');
        expect(roleOf(150)).toBeNull();
    });

    it('a role merely NAMED Client is not the Client role', async () => {
        store.tables.roles.push({ id: 24, organization_id: ORG, name: 'Client', description: null, is_system: false });
        store.tables.users.push({ id: 151, organization_id: ORG, role_id: 24, name: 'x', display_name: null, deleted_at: null });
        await expect(promoteUserToMember(151, ORG)).rejects.toThrow('Only a client can be promoted to member.');
        expect(roleOf(151)).toBe(24);
    });

    it('a Client over the plan\'s member cap is still refused by the cap', async () => {
        h.capMax = 6; // 111, 121, 131, 201, 202 and 211 hold every seat (the deleted are not counted)
        await expect(promoteUserToMember(101, ORG)).rejects.toThrow(/^MEMBER_CAP_EXCEEDED:/);
        expect(roleOf(101)).toBe(ROLE.client);
    });

    it('a member of another org is refused, audited', async () => {
        const err = await promoteUserToMember(901, ORG).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(store.tables.users.find((u) => u.id === 901)?.role_id).toBe(ROLE.foreign);
    });
});

describe('admin:promote_user cannot demote staff', () => {
    const promote = (targetUserId: number) =>
        // The dispatcher's acting user, as it reaches the handler (the Member set given is judged by assertCanAssignRole).
        adminActions['admin:promote_user']({ targetUserId, organizationId: ORG, user: { id: 131, roleId: ROLE.admin, permissions: ['admin:user:update_role'] } } as never);

    it('aimed at an Admin, it is refused and the Admin stays an Admin', async () => {
        await expect(promote(131)).rejects.toThrow('Only a client can be promoted to member.');
        expect(roleOf(131)).toBe(ROLE.admin);
    });

    it('aimed at a Client, it promotes', async () => {
        await promote(101);
        expect(roleOf(101)).toBe(ROLE.member);
    });
});

// =============================================================================
// The BULK path under the same rule
// =============================================================================
// It set ANY target not already on the Member role to Member, so a register read before another officer moved
// somebody — or a call naming staff directly — "promoted" an Admin or a Dispatcher DOWN to Member. Only a target on
// the system Client ROLE ID is promoted; the write is a compare-and-set on that role, so one moved between the read
// and the write is skipped, never written.
describe('bulkPromoteUsersToMember — clients only, by the Client ROLE ID', () => {
    const ACTOR = { id: 131, roleId: ROLE.admin, permissions: ['admin:user:update_role'] };

    it('promotes the clients in a mixed selection and skips everyone else, who keep their sets', async () => {
        const res = await bulkPromoteUsersToMember([101, 131, 121, 201, 111, 102], ORG, ACTOR);
        expect(res).toEqual({ updated: 2, total: 6, skipped: 4, capExceeded: 0 });
        expect(roleOf(101)).toBe(ROLE.member);
        expect(roleOf(102)).toBe(ROLE.member);
        expect(roleOf(131)).toBe(ROLE.admin);
        expect(roleOf(121)).toBe(ROLE.dispatcher);
        expect(roleOf(201)).toBe(ROLE.recruiters);
        expect(roleOf(111)).toBe(ROLE.member);
        // Each target went through the capped promote, from the Client role to Member: only the two clients moved.
        expect(h.rpcCalls.map((c) => c.p_user)).toEqual([101, 131, 121, 201, 111, 102]);
        for (const c of h.rpcCalls) expect(c).toMatchObject({ p_org: ORG, p_client_role: ROLE.client, p_member_role: ROLE.member });
    });

    it('a selection of staff alone writes nothing', async () => {
        const res = await bulkPromoteUsersToMember([131, 121], ORG, ACTOR);
        expect(res).toEqual({ updated: 0, total: 2, skipped: 2, capExceeded: 0 });
        expect(roleOf(131)).toBe(ROLE.admin);
        expect(roleOf(121)).toBe(ROLE.dispatcher);
        expect(userWrites()).toEqual([]);
    });

    it('a set merely NAMED Client is not the Client role', async () => {
        store.tables.roles.push({ id: 24, organization_id: ORG, name: 'Client', description: null, is_system: false });
        store.tables.users.push({ id: 151, organization_id: ORG, role_id: 24, name: 'x', display_name: null, deleted_at: null });
        const res = await bulkPromoteUsersToMember([151], ORG, ACTOR);
        expect(res.updated).toBe(0);
        expect(roleOf(151)).toBe(24);
    });

    it('a client moved to a staff set before their promote is not written (the compare-and-set)', async () => {
        // Another officer gives 102 the Dispatcher set after this batch was asked for them as a client.
        const rpc = h.rpc;
        h.rpc = (fn, args) => {
            if (args.p_user === 102) { const row = store.tables.users.find((u) => u.id === 102); if (row) row.role_id = ROLE.dispatcher; }
            return rpc(fn, args);
        };
        const res = await bulkPromoteUsersToMember([101, 102], ORG, ACTOR);
        expect(res).toEqual({ updated: 1, total: 2, skipped: 1, capExceeded: 0 });
        expect(roleOf(101)).toBe(ROLE.member);
        expect(roleOf(102)).toBe(ROLE.dispatcher);
    });

    it('the member cap still holds, counted only over clients', async () => {
        h.capMax = 7; // six seats held (111, 121, 131, 201, 202, 211): one left
        const res = await bulkPromoteUsersToMember([131, 101, 102], ORG, ACTOR);
        expect(res).toEqual({ updated: 1, total: 3, skipped: 1, capExceeded: 1 });
        expect(roleOf(131)).toBe(ROLE.admin);
        expect(roleOf(101)).toBe(ROLE.member);
        expect(roleOf(102)).toBe(ROLE.client);
    });

    // The batch read only pricing_tier, so a paid tier whose subscription had lapsed promoted up to the paid limit, where
    // every single promote is refused. It is judged by promoteCapOf now, as they are.
    it('a cap refused before any count (a lapsed paid subscription) promotes nobody: every target over capacity', async () => {
        h.capRefusal = new Error('MEMBER_CAP_EXCEEDED:' + JSON.stringify({ allowed: false, reason: 'subscription_inactive', currentCount: 6, limit: 50, tier: 'pro' }));
        const res = await bulkPromoteUsersToMember([101, 102], ORG, ACTOR);
        expect(res).toEqual({ updated: 0, total: 2, skipped: 0, capExceeded: 2 });
        expect(roleOf(101)).toBe(ROLE.client);
        expect(roleOf(102)).toBe(ROLE.client);
        expect(h.rpcCalls).toEqual([]);
    });
});
