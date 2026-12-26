import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The Client role is LOCKED, and "is a client" is a role IDENTITY
// =============================================================================
//
// The Client role's permission set is fixed by design: enough to log in, see the
// client dashboard, and raise a service request. Two separate facts make that real,
// and neither existed before:
//
//  1. THE LOCK. The roles editor (lib/db/rolesEditor.ts) refuses the Client system role
//     on every path — the save, the preview and the per-member test — checked before the
//     grant matrix is read, so it holds even when the matrix cannot be. The SAVE refuses
//     with an AUDITED SecurityDenial; the read-only preview and test refuse with a plain
//     Error, so opening the Client role writes no false security record. Previously
//     CLIENT_DEFAULT_PERMS was applied only by the seeder, repairDatabase and the portal
//     integrity audit — all drift CORRECTION after the fact — and then the RPC handler
//     refused with a bare Error that left no audit record.
//  2. THE DISCRIMINATOR. The Client-denial gates ask isClientCaller, which compares
//     the system Client ROLE ID. Not the role NAME — that was the whole bug: the tier
//     was name-derived and `addRole` has no reserved-name check, so a permissionless
//     role called "Officer" (or "Admin") passed every denial. And not a bare
//     permission test either, which an org whose Client role drifted BEFORE the lock
//     would defeat.

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { updateRolePermissions, previewRolePermissions, testRoleChange, roleBaseVersion } = await import('../lib/db/rolesEditor');
const { isClientCaller, isClientCallerFailOpen, placedClientRoleId } = await import('../lib/db/common');
const { SecurityDenial } = await import('../lib/errors');

// getSystemRoles caches per org, so every case uses a fresh org id.
let n = 0;
const freshOrg = () => `org-lock-${++n}`;
let store: RowStore;
const ADMIN = { id: 1, roleId: 13 };

const seed = (org: string, extraRoles: Array<{ id: number; name: string; is_system: boolean }> = []) => {
    store = makeRowStore({
        permissions: [
            { id: 1, name: 'request:create', description: 'Create Requests', category: 'Requests' },
            { id: 2, name: 'academy:instruct', description: 'Teach', category: 'Academy' },
        ],
        roles: [
            { id: 10, organization_id: org, name: 'Client', description: null, is_system: true },
            { id: 11, organization_id: org, name: 'Member', description: null, is_system: true },
            { id: 12, organization_id: org, name: 'Dispatcher', description: null, is_system: true },
            { id: 13, organization_id: org, name: 'Admin', description: null, is_system: true },
            ...extraRoles.map((r) => ({ ...r, organization_id: org, description: null })),
        ],
        role_permissions: [{ role_id: 10, permission_id: 1 }],
        users: [
            { id: 5, organization_id: org, role_id: 10, name: 'A client', display_name: null, deleted_at: null },
            { id: 6, organization_id: org, role_id: 11, name: 'A member', display_name: null, deleted_at: null },
        ],
        organization_bans: [],
    });
    h.store = store as unknown as typeof h.store;
};

describe('the Client role is locked against permission edits', () => {
    beforeEach(() => seed('unused'));

    it('refuses to rewrite the Client role — an audited SecurityDenial — and never writes', async () => {
        const org = freshOrg();
        seed(org);
        const err = await updateRolePermissions(10, ['request:create', 'academy:instruct'], org, { actor: ADMIN, baseVersion: roleBaseVersion(['request:create']) }).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toMatch(/Client role is locked/i);
        expect(err.auditEvent).toBe('authz.role_escalation.denied');
        expect(store.writes()).toEqual([]);
    });

    it('refuses the preview and the per-member test on the Client role too, with no security record', async () => {
        const org = freshOrg();
        seed(org);
        for (const read of [
            previewRolePermissions({ organizationId: org, roleId: 10, permissionNames: ['academy:instruct'], actor: ADMIN }),
            testRoleChange({ organizationId: org, roleId: 10, permissionNames: [], targetUserId: 6 }),
        ]) {
            const err = await read.catch((e) => e);
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(SecurityDenial);
            expect(err.message).toMatch(/Client role is locked/i);
        }
        expect(store.writes()).toEqual([]);
    });

    it('still allows a NON-client role to be edited', async () => {
        const org = freshOrg();
        seed(org);
        await expect(updateRolePermissions(11, ['academy:instruct'], org, { actor: ADMIN, baseVersion: roleBaseVersion([]) }))
            .resolves.toMatchObject({ affectedCount: 1 });
    });

    it('a custom role NAMED Client is not locked — the lock keys on the system role id', async () => {
        const org = freshOrg();
        seed(org, [{ id: 30, name: 'Client', is_system: false }]);
        await expect(updateRolePermissions(30, ['academy:instruct'], org, { actor: ADMIN, baseVersion: roleBaseVersion([]) }))
            .resolves.toMatchObject({ affectedCount: 0 });
    });

    it('still refuses a role belonging to another org (the pre-existing guard)', async () => {
        const org = freshOrg();
        seed('someone-else');
        await expect(updateRolePermissions(11, ['request:create'], org, { actor: ADMIN, baseVersion: 'x' }))
            .rejects.toThrow(/does not belong to your organization/i);
    });

    it('fails closed with no org', async () => {
        await expect(updateRolePermissions(11, ['x'], undefined, { actor: ADMIN, baseVersion: 'x' }))
            .rejects.toThrow(/organizationId is required/i);
    });
});

describe('isClientCaller keys on the system Client role id', () => {
    beforeEach(() => seed('unused'));

    it('is TRUE for a caller holding the Client role id', async () => {
        const org = freshOrg();
        seed(org);
        expect(await isClientCaller(org, { roleId: 10, permissions: [] })).toBe(true);
    });

    it('is FALSE for a member role, even with no permissions at all', async () => {
        // The over-blocking direction. A permissionless custom role is not the org's
        // Client role, so it is not denied the client-gated namespaces — the old
        // name-derived tier fell through to Client and denied it.
        const org = freshOrg();
        seed(org);
        expect(await isClientCaller(org, { roleId: 11, permissions: [] })).toBe(false);
    });

    it('is TRUE for the Client role EVEN IF it has drifted and holds a staff perm', async () => {
        // The reason this is role id and not a permission test. An org whose Client
        // role was edited before the lock landed still has the extra grant until
        // repairDatabase runs; a permission test would read that as staff.
        const org = freshOrg();
        seed(org);
        expect(await isClientCaller(org, { roleId: 10, permissions: ['academy:instruct', 'blueprint:craft'] })).toBe(true);
    });

    it('a role NAMED like staff buys nothing — the id is what is compared', async () => {
        // A second, org-created role literally named "Admin" (addRole allows this).
        // It is not is_system, so it is not a system role, and holding it does not
        // make the caller a client either — but crucially it grants no tier anywhere.
        const org = freshOrg();
        seed(org, [{ id: 99, name: 'Admin', is_system: false }]);
        expect(await isClientCaller(org, { roleId: 99, permissions: [] })).toBe(false);
    });

    it('FAILS CLOSED when the Client role cannot be placed: every caller is a Client, whatever they hold', async () => {
        // "A Client role that cannot be placed fails closed". The old fallback read a staff view
        // permission as "not a Client", which admitted a Client whose role had drifted.
        seed('nobody');
        expect(await isClientCaller(freshOrg(), { roleId: 10, permissions: [] })).toBe(true);
        expect(await isClientCaller(freshOrg(), { roleId: 10, permissions: ['operations:view'] })).toBe(true);
        expect(await isClientCaller(undefined, { roleId: 11, permissions: ['operations:view'] })).toBe(true);
        expect(await placedClientRoleId(freshOrg())).toBeNull();
    });

    it('a failed roles read is the same refusal, never the staff fallback', async () => {
        const org = freshOrg();
        seed(org);
        store.fail = (call) => (call.table === 'roles' ? { code: '08006', message: 'connection failure' } : null);
        expect(await isClientCaller(org, { roleId: 11, permissions: ['operations:view'] })).toBe(true);
        expect(await placedClientRoleId(org)).toBeNull();
    });

    it('the fail-open form (platform text only) keeps the staff-permission fallback, and agrees once the role is placed', async () => {
        seed('nobody');
        expect(await isClientCallerFailOpen(freshOrg(), { roleId: 10, permissions: [] })).toBe(true);
        expect(await isClientCallerFailOpen(freshOrg(), { roleId: 10, permissions: ['operations:view'] })).toBe(false);
        const org = freshOrg();
        seed(org);
        expect(await placedClientRoleId(org)).toBe(10);
        expect(await isClientCallerFailOpen(org, { roleId: 10, permissions: ['operations:view'] })).toBe(true);
        expect(await isClientCallerFailOpen(org, { roleId: 11, permissions: [] })).toBe(false);
        expect(await isClientCallerFailOpen(org, null)).toBe(true);
    });

    it('treats a missing user as a client', async () => {
        expect(await isClientCaller(freshOrg(), null)).toBe(true);
        expect(await isClientCaller(freshOrg(), undefined)).toBe(true);
    });
});
