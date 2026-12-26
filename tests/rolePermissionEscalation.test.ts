import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';

// (a) no amplification, over the grants the save ADDS only, each held EXACTLY by the actor's
//       ROLE grants (never the session's resolved set, never through the implication ladder);
//   (b) the role's current tier AND its proposed tier must both sit below the actor's; a system
//       role's proposed tier is the higher of its slot and its proposed grants.
// The escape is role IDENTITY — the org's system Admin role by id — never a tier and never a
// name. Stubbing the system-role lookup keeps these unit-level.
const h = vi.hoisted(() => ({
    getSystemRoles: vi.fn(),
    store: null as unknown as { client: { from: (t: string) => unknown } },
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    getSystemRoles: h.getSystemRoles,
}));
const SYS = {
    client: { id: 1, name: 'Client' },
    member: { id: 2, name: 'Member' },
    dispatcher: { id: 3, name: 'Dispatcher' },
    // Deliberately renamed: the tier must follow the system-role IDENTITY, not
    // the name, in both directions.
    admin: { id: 4, name: 'Commander' },
};
h.getSystemRoles.mockResolvedValue(SYS);

const { assertCanManageRolePermissions, checkRoleEscalation, tierForRole, tierOfGrants } = await import('../lib/db/users');

let store: RowStore;
beforeEach(() => {
    store = makeRowStore({ roles: [], role_permissions: [], permissions: [] });
    h.store = store as unknown as typeof h.store;
});

const DISPATCHER_GRANTS = ['request:accept', 'request:dispatch', 'admin:access', 'admin:config:roles', 'academy:view'];
const check = (over: Partial<Parameters<typeof checkRoleEscalation>[0]>) => checkRoleEscalation({
    actorRoleId: 3, actorRoleGrants: DISPATCHER_GRANTS, roleId: 99, currentGrants: [], proposedGrants: [], sysRoles: SYS, ...over,
});

describe('assertCanManageRolePermissions — privilege ceiling', () => {
    it('allows an actor on the system Admin role (full control)', async () => {
        await expect(assertCanManageRolePermissions(
            { id: 1, roleId: 4, permissions: [] } as never,
            3, ['admin:access'], 'org-1', { currentGrants: [], actorRoleGrants: [] },
        )).resolves.toBeUndefined();
    });

    it('blocks a non-Admin from granting a permission their role does not hold, naming it by its label', async () => {
        await expect(assertCanManageRolePermissions(
            { id: 2, roleId: 3, permissions: ['warrant:view', 'admin:config:roles'] } as never,
            99, ['hr:admin'], 'org-1',
            { currentGrants: [], actorRoleGrants: DISPATCHER_GRANTS, labels: new Map([['hr:admin', 'Full HR Administration']]) },
        )).rejects.toThrow('You can\'t grant a permission you don\'t have: Full HR Administration.');
    });

    it('names at most five, then counts the rest', async () => {
        const wanted = ['a:1', 'a:2', 'a:3', 'a:4', 'a:5', 'a:6', 'a:7'];
        await expect(assertCanManageRolePermissions(
            { id: 2, roleId: 3 } as never, 99, wanted, 'org-1',
            { currentGrants: [], actorRoleGrants: DISPATCHER_GRANTS, labels: new Map(wanted.map((p) => [p, `Label ${p.slice(2)}`])) },
        )).rejects.toThrow('You can\'t grant a permission you don\'t have: Label 1, Label 2, Label 3, Label 4, Label 5 and 2 more.');
    });

    it('a tier refusal is one plain line, and still an audited denial', async () => {
        const err = await assertCanManageRolePermissions(
            { id: 2, roleId: 3 } as never, 99, ['admin:access'], 'org-1',
            { currentGrants: [], actorRoleGrants: DISPATCHER_GRANTS },
        ).catch((e) => e);
        expect(err.message).toBe('You can\'t change a permission set at your level or above.');
        expect(err.auditEvent).toBe('authz.role_escalation.denied');
    });

    it('a role merely NAMED Admin gets no escape — identity decides', async () => {
        // roleId 3 is the Dispatcher system role. Before the fix this actor returned at the
        // top on `actor.role === 'Admin'` and could grant itself every permission.
        await expect(assertCanManageRolePermissions(
            { id: 3, role: 'Admin', roleId: 3, permissions: ['admin:config:roles'] } as never,
            99, ['admin:user:ban'], 'org-1', { currentGrants: [], actorRoleGrants: DISPATCHER_GRANTS },
        )).rejects.toThrow(/You can't grant a permission you don't have/);
    });

    it('rejects when actor identity is missing', async () => {
        await expect(assertCanManageRolePermissions(null, 3, [], 'org-1'))
            .rejects.toThrow(/who is making this change/i);
    });

    it('without preloaded grants it reads them, org-scoped: an out-of-org actor role holds nothing', async () => {
        // The grant read embeds the permission name, which the row store cannot project, so
        // role_permissions answers in the embed's shape here. Actor role 50 holds academy:view.
        const grantsByRole: Record<number, string[]> = { 50: ['academy:view', 'request:dispatch'], 99: [] };
        const rpBuilder = () => {
            let roleId = 0;
            const b = {
                select: () => b,
                eq: (_c: string, v: number) => { roleId = v; return b; },
                order: () => b,
                limit: () => b,
                then: (resolve: (v: unknown) => unknown) =>
                    resolve({ data: (grantsByRole[roleId] ?? []).map((name) => ({ permission: { name } })), error: null }),
            };
            return b;
        };
        h.store = { client: { from: (t: string) => (t === 'role_permissions' ? rpBuilder() : store.client.from(t)) } };

        store.tables.roles = [{ id: 50, organization_id: 'org-1' }, { id: 99, organization_id: 'org-1' }];
        await expect(assertCanManageRolePermissions({ id: 2, roleId: 50 } as never, 99, ['academy:view'], 'org-1'))
            .resolves.toBeUndefined();

        store.tables.roles = [{ id: 50, organization_id: 'org-OTHER' }, { id: 99, organization_id: 'org-1' }];
        // Without the editor's labels the refusal reads them from the catalogue.
        store.tables.permissions = [{ id: 6, name: 'academy:view', description: 'Use the Academy' }];
        await expect(assertCanManageRolePermissions({ id: 2, roleId: 50 } as never, 99, ['academy:view'], 'org-1'))
            .rejects.toThrow('You can\'t grant a permission you don\'t have: Use the Academy.');
        // A catalogue that cannot be read words it with the name; the refusal still stands.
        store.fail = (c) => (c.table === 'permissions' ? { code: 'XX000', message: 'boom' } : null);
        await expect(assertCanManageRolePermissions({ id: 2, roleId: 50 } as never, 99, ['academy:view'], 'org-1'))
            .rejects.toThrow('You can\'t grant a permission you don\'t have: academy:view.');
    });
});

describe('checkRoleEscalation (a): added grants only, held exactly, against ROLE grants', () => {
    it('a grant the role already has is not the actor\'s doing', () => {
        // The old rule checked every proposed name, so re-saving a role that holds hr:admin
        // (which a Dispatcher lacks) was refused even when nothing new was granted.
        expect(check({ currentGrants: ['hr:admin'], proposedGrants: ['hr:admin', 'academy:view'] })).toEqual({ refused: false });
    });

    it('an added grant the actor does not hold is refused, by name', () => {
        expect(check({ proposedGrants: ['academy:view', 'hr:admin'] })).toEqual({ refused: true, reason: 'not_held', permissions: ['hr:admin'] });
    });

    it('exactly, not through the ladder: intel:view:clearance does not let you grant intel:view', () => {
        // The ladder says intel:view:clearance satisfies intel:view, but the roster's clearance
        // visibility asks intel:view literally, so granting it would hand out what the editor's
        // own role cannot use.
        expect(check({ actorRoleGrants: ['intel:view:clearance', 'request:dispatch'], proposedGrants: ['intel:view'] }))
            .toEqual({ refused: true, reason: 'not_held', permissions: ['intel:view'] });
        expect(check({ actorRoleGrants: ['intel:view', 'request:dispatch'], proposedGrants: ['intel:view'] })).toEqual({ refused: false });
        // Likewise hr:admin grants hr:admin, and only that.
        const grants = [...DISPATCHER_GRANTS, 'hr:admin'];
        expect(check({ actorRoleGrants: grants, proposedGrants: ['hr:recruiter', 'hr:manager'] }))
            .toEqual({ refused: true, reason: 'not_held', permissions: ['hr:recruiter', 'hr:manager'] });
        expect(check({ actorRoleGrants: grants, proposedGrants: ['hr:admin'] })).toEqual({ refused: false });
        expect(check({ actorRoleGrants: ['hr:recruiter', 'request:dispatch'], proposedGrants: ['hr:admin'] }))
            .toEqual({ refused: true, reason: 'not_held', permissions: ['hr:admin'] });
    });
});

describe('checkRoleEscalation (b): current AND proposed tier below the actor\'s', () => {
    it('refuses lifting a tier-1 custom role to tier 4 with a grant the actor holds', () => {
        // The finding: the Dispatcher system role (tier 3) holds admin:access by default.
        expect(check({ proposedGrants: ['admin:access'] })).toEqual({ refused: true, reason: 'tier', currentTier: 1, proposedTier: 4, actorTier: 3 });
        expect(check({ proposedGrants: ['request:dispatch'] })).toMatchObject({ refused: true, reason: 'tier', proposedTier: 3 });
    });

    it('refuses stripping a custom role that already sits at or above the actor', () => {
        // The proposal LOWERS the role (tier 4 → 1), so only its current tier can refuse it.
        expect(check({ currentGrants: ['admin:access'], proposedGrants: [] }))
            .toEqual({ refused: true, reason: 'tier', currentTier: 4, proposedTier: 1, actorTier: 3 });
    });

    it('refuses a role already at or above the actor, their own included', () => {
        expect(check({ roleId: 3, currentGrants: DISPATCHER_GRANTS, proposedGrants: DISPATCHER_GRANTS })).toMatchObject({ refused: true, reason: 'tier', currentTier: 3 });
        expect(check({ roleId: 4 })).toMatchObject({ refused: true, reason: 'tier', currentTier: 4 });
    });

    it('a system role is judged by the higher of its slot and its proposed grants', () => {
        // The Dispatcher system role (tier 3) cannot put a tier input on the Member role (slot 2).
        expect(check({ roleId: 2, proposedGrants: ['admin:access'] })).toEqual({ refused: true, reason: 'tier', currentTier: 2, proposedTier: 4, actorTier: 3 });
        expect(check({ roleId: 2, proposedGrants: ['request:dispatch'] })).toMatchObject({ refused: true, reason: 'tier', proposedTier: 3 });
        expect(check({ actorRoleGrants: [...DISPATCHER_GRANTS, 'request:triage'], roleId: 2, proposedGrants: ['request:triage'] })).toMatchObject({ refused: true, reason: 'tier', proposedTier: 3 });
        // A grant it holds that is no tier input goes on the Member role as before.
        expect(check({ roleId: 2, currentGrants: ['request:accept'], proposedGrants: ['request:accept', 'academy:view'] })).toEqual({ refused: false });
        // The slot is still the floor: stripping the Member role never ranks it below tier 2.
        expect(check({ roleId: 2, currentGrants: ['request:accept'], proposedGrants: [] })).toEqual({ refused: false });
        expect(check({ actorRoleId: 2, actorRoleGrants: ['admin:config:roles'], roleId: 2, proposedGrants: [] }))
            .toMatchObject({ refused: true, reason: 'tier', currentTier: 2, proposedTier: 2, actorTier: 2 });
    });

    it('allows a change that stays below the actor', () => {
        expect(check({ proposedGrants: ['request:accept', 'academy:view'] })).toEqual({ refused: false });
    });

    it('the system Admin role escapes by identity, whatever its tier arithmetic', () => {
        expect(check({ actorRoleId: 4, actorRoleGrants: [], roleId: 4, proposedGrants: ['anything:at_all'] })).toEqual({ refused: false });
        // A custom role carrying admin:access is tier 4 but is NOT the Admin role.
        expect(check({ actorRoleId: 50, actorRoleGrants: ['admin:access', 'admin:config:roles'], proposedGrants: ['admin:access'] }))
            .toMatchObject({ refused: true, reason: 'tier', actorTier: 4, proposedTier: 4 });
    });
});

describe('the tier rule has one copy', () => {
    it('tierOfGrants reads the four inputs', () => {
        expect(tierOfGrants(['admin:access'])).toBe(4);
        expect(tierOfGrants(['request:triage'])).toBe(3);
        expect(tierOfGrants(['user:toggle_duty'])).toBe(2);
        expect(tierOfGrants(['academy:manage'])).toBe(1);
    });

    it('tierForRole places system roles by slot and fails closed without a role', () => {
        expect(tierForRole(4, [], SYS)).toBe(4);
        expect(tierForRole(1, ['admin:access'], SYS)).toBe(1);
        expect(tierForRole(null, ['admin:access'], SYS)).toBe(1);
        expect(tierForRole(77, ['request:dispatch'], SYS)).toBe(3);
    });
});
