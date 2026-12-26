import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// Who holds a permission, the role half in ONE statement (lib/db/permissionHolders.ts orgRolesWithGrants): this org's roles with
// each role's grants among the satisfying names embedded, where it was the permissions, the roles, the grants and their count
// one after another. The pieces are still the answer where one statement cannot say it all, and both are the same answer for
// every permission of the catalogue. tests/permissionHolders.test.ts runs the gate's equivalence over the pieces.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));
vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});

const { cache } = await import('../lib/cache');
const { rolesHoldingPermission, usersHoldingPermission, HolderLookupUnavailable } = await import('../lib/db/permissionHolders');
const { permissionSatisfied } = await import('../lib/permissionImplications');
const { resolvePermissions } = await import('../lib/permissionResolver');
const { permissionCatalogue } = await import('./fixtures/permissionCatalogue');

const ORG = 'org-h';
const CATALOGUE = [...permissionCatalogue()].sort();
const pid = (name: string) => CATALOGUE.indexOf(name) + 1;
const GRANTS: Record<number, string[]> = {
    1: ['request:create', 'finance:view', 'hr:recruiter'],
    2: ['request:accept', 'intel:view:clearance', 'academy:view', 'hr:view'],
    3: ['admin:access', 'request:dispatch', 'finance:view'],
    4: CATALOGUE.filter((p) => p !== 'finance:approve'),
    5: ['hr:admin'], 6: ['hr:manager'], 7: ['academy:manage'], 8: ['academy:instruct'], 9: [],
    20: CATALOGUE,
};
const ORG_ROLES = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** `embeds`: what a database that can embed them answers; without it the fake's roles come back bare. */
function seed(embeds: boolean) {
    cache.clear();
    h.fake.reset();
    if (embeds) h.fake.children = { roles: 'role_id' };
    h.fake.tables = {
        permissions: CATALOGUE.map((name) => ({ id: pid(name), name })),
        roles: [...ORG_ROLES.map((id) => ({ id, organization_id: ORG, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1] ?? `Role ${id}`, is_system: id <= 4 })),
            { id: 20, organization_id: 'elsewhere', name: 'Everything', is_system: false }],
        role_permissions: Object.entries(GRANTS).flatMap(([roleId, names]) => names.map((name) => ({ role_id: Number(roleId), permission_id: pid(name), permission: { name } }))),
        users: ORG_ROLES.map((id) => ({ id: 100 + id, organization_id: ORG, role_id: id, deleted_at: null })),
        office_grant_policy: [],
    };
}
const askedOf = (table: string) => h.fake.calls.filter((c) => c.table === table).length;
beforeEach(() => seed(true));

/** The gate's answer, in plain code. */
const oracle = (p: string) => ORG_ROLES.filter((id) => id !== 1 && permissionSatisfied(resolvePermissions({ roleGrants: GRANTS[id] }), p));

describe('the role half in one statement', () => {
    it('is the gate\'s answer and the pieces\' answer, for every permission of the catalogue and one that is not in it', async () => {
        for (const p of [...CATALOGUE, 'nope:never']) {
            seed(true);
            const one = await rolesHoldingPermission(ORG, p);
            seed(false);
            const pieces = await rolesHoldingPermission(ORG, p);
            expect(one, p).toEqual({ roleIds: oracle(p), saturated: false });
            expect(one, p).toEqual(pieces);
        }
    });

    it('asks the roles once: no permissions, no grants, no count', async () => {
        await rolesHoldingPermission(ORG, 'finance:view', { excludeClients: false });
        expect(h.fake.calls.map((c) => c.table)).toEqual(['roles']);
        const call = h.fake.calls[0];
        expect(call.filters).toEqual([['eq', 'organization_id', ORG], ['in', 'grants.permission.name', ['finance:view']]]);
        expect(call.limit).toBe(500);
    });

    it('a ladder asks for every name that satisfies it, an exact list for its own', async () => {
        await rolesHoldingPermission(ORG, 'academy:view', { excludeClients: false });
        expect((h.fake.calls[0].filters[1][2] as string[]).sort()).toEqual(['academy:instruct', 'academy:manage', 'academy:view']);
        expect((await rolesHoldingPermission(ORG, 'hr:recruiter', { match: { anyOf: ['hr:recruiter', 'hr:admin'] }, excludeClients: false })).roleIds).toEqual([1, 4, 5]);
    });

    it('another org\'s role, and a grant of a name that was not asked for, are never counted', async () => {
        h.fake.tables.roles = h.fake.tables.roles.map((r) => (r.id === 9 ? { ...r, grants: [{ permission: { name: 'admin:data:purge' } }, { permission: null }, {}] } : r));
        // A server that answered the list unfiltered.
        h.fake.children = {};
        for (const r of h.fake.tables.roles) if (!('grants' in r)) r.grants = [{ permission: { name: r.id === 2 ? 'finance:view' : 'wiki:view' } }];
        expect((await rolesHoldingPermission(ORG, 'finance:view')).roleIds).toEqual([2]);
        expect(askedOf('role_permissions')).toBe(0);
    });

    it('the members are the same walk\'s: live, off the Client role, ordered', async () => {
        expect((await usersHoldingPermission(ORG, 'finance:view')).ids).toEqual([103, 104]);
        expect(askedOf('permissions')).toBe(0);
    });
});

describe('read in pieces where one statement cannot say it all', () => {
    it.each(['PGRST200', 'PGRST201', '42703', '42P01'])('a database that cannot embed it (%s)', async (code) => {
        h.fake.failEmbed('roles', 'role_permissions', code);
        expect((await rolesHoldingPermission(ORG, 'finance:view')).roleIds).toEqual(oracle('finance:view'));
        expect(askedOf('permissions')).toBe(1);
    });

    it('roles that come back without their lists, and a list that is no list', async () => {
        seed(false);
        expect((await rolesHoldingPermission(ORG, 'finance:view')).roleIds).toEqual(oracle('finance:view'));
        expect(askedOf('role_permissions')).toBeGreaterThan(0);
        seed(false);
        for (const r of h.fake.tables.roles) r.grants = 'x';
        expect((await rolesHoldingPermission(ORG, 'finance:view')).roleIds).toEqual(oracle('finance:view'));
    });

    it('an org at the role limit, whose count alone says whether the walk saw every role', async () => {
        h.fake.tables.roles.push(...Array.from({ length: 520 }, (_, i) => ({ id: 1000 + i, organization_id: ORG, name: `Extra ${i}`, is_system: false })));
        expect(await rolesHoldingPermission(ORG, 'finance:view')).toEqual({ roleIds: oracle('finance:view'), saturated: true });
        expect(askedOf('permissions')).toBe(1);
    });

    it('more names than one read takes: saturated, as it always was, and the one statement is not sent', async () => {
        const anyOf = [...CATALOGUE.slice(0, 40), ...Array.from({ length: 15 }, (_, i) => `made:up:${i}`)];
        const { saturated } = await rolesHoldingPermission(ORG, 'finance:view', { match: { anyOf }, excludeClients: false });
        expect(saturated).toBe(true);
        expect(h.fake.calls[0].table).toBe('permissions');
    });
});

describe('a read that failed is refused, never read around', () => {
    it('the one statement failing throws, names its step, and asks no pieces', async () => {
        h.fake.failOn('roles', 1, '57014');
        const err = await rolesHoldingPermission(ORG, 'finance:view', { excludeClients: false }).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(HolderLookupUnavailable);
        expect(err).toMatchObject({ step: 'roles', pgCode: '57014' });
        expect(h.fake.calls.map((c) => c.table)).toEqual(['roles']);
    });

    it('a piece failing after it still throws its own step', async () => {
        seed(false);
        h.fake.failOn('permissions', 1, '57014');
        await expect(rolesHoldingPermission(ORG, 'finance:view', { excludeClients: false })).rejects.toMatchObject({ step: 'permissions' });
    });

    it('an organization is required', async () => {
        await expect(rolesHoldingPermission('', 'finance:view')).rejects.toThrow('organizationId is required');
    });
});
