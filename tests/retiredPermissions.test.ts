import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { seedRolesOrg, grantNames, ROLE, CATALOGUE } from './fixtures/rolesEditorOrg';

// =============================================================================
// Retired permissions: kept for a rollback, used by nothing (lib/retiredPermissions.ts)
// =============================================================================
// Seats carry their powers, so gov:elected_official and gov:issue_orders gate nothing. They stay in the catalogue and on
// every role that holds them (a v15 rollback finds them), and.
//   - the roles editor hides them: not in the catalogue it shows, not in a role's list, not in its version;
//   - a save neither shows nor removes one; ADDING one is refused by the save and by the escalation check, for every
//     actor, the system Admin role included;
//   - Repair's Admin sync never adds one (and never takes one away);
//   - a notice addressed to one reaches nobody;
//   - an office never confers one; a position write strips it (tests/govPositionGrantValidation, officeGrantsPolicy).

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    broadcasts: [] as Array<{ event: string }>,
    seeded: [] as string[],
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => {
            const b = h.store.client.from(t) as Record<string, (...args: unknown[]) => unknown>;
            if (!('not' in b)) {
                b.not = (col: unknown, op: unknown, val: unknown) => {
                    if (op !== 'is' || val !== null) throw new Error(`row store shim: unmodelled not(${String(op)})`);
                    return b.neq(col, '\u0000no-row-holds-this');
                };
            }
            return b;
        },
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (_org: unknown, event: string) => { h.broadcasts.push({ event }); return Promise.resolve(); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/seeder', () => ({
    seedNewOrganization: async (organizationId: string) => { h.seeded.push(organizationId); return { success: true }; },
}));

const { RETIRED_PERMISSIONS, isRetiredPermission, withoutRetired } = await import('../lib/retiredPermissions');
const { updateRolePermissions, getRoleDetails, getRolesOverview, previewRolePermissions, testRoleChange, roleBaseVersion } = await import('../lib/db/rolesEditor');
const { checkRoleEscalation } = await import('../lib/db/users');
const { repairDatabase } = await import('../lib/db/system');
const { resolveAudience } = await import('../lib/db/notificationAudience');
const { getSystemRoles } = await import('../lib/db/common');
const { SecurityDenial } = await import('../lib/errors');

const ELECTED = 30;
const ISSUE = 31;
let n = 0;
let ORG = '';
let store: RowStore;
beforeEach(() => {
    ORG = `org-retired-${++n}`;
    store = makeRowStore();
    seedRolesOrg(store, ORG);
    store.tables.permissions.push(
        { id: ELECTED, name: 'gov:elected_official', description: 'Propose/Vote on Legislation', category: 'Government' },
        { id: ISSUE, name: 'gov:issue_orders', description: 'Issue Executive Orders', category: 'Government' },
    );
    // The Admin role, the HR Lead and the Recruiters hold gov:elected_official, as v15 orgs do; nobody holds gov:issue_orders.
    store.tables.role_permissions.push(
        { role_id: ROLE.admin, permission_id: ELECTED }, { role_id: ROLE.hrLead, permission_id: ELECTED }, { role_id: ROLE.recruiters, permission_id: ELECTED },
    );
    h.store = store as unknown as typeof h.store;
    h.broadcasts = [];
    h.seeded = [];
});

const ADMIN_ACTOR = { id: 999, roleId: ROLE.admin };
const shown = (roleId: number) => grantNames(store, roleId).filter((p) => !isRetiredPermission(p));
const save = (roleId: number, names: string[]) => updateRolePermissions(roleId, names, ORG, { actor: ADMIN_ACTOR, baseVersion: roleBaseVersion(shown(roleId)) });

describe('the list', () => {
    it('is the two retirements and warrant:view (, e), each with what took its place', () => {
        expect(Object.keys(RETIRED_PERMISSIONS).sort()).toEqual(['gov:elected_official', 'gov:issue_orders', 'warrant:view']);
        expect(isRetiredPermission('gov:elected_official')).toBe(true);
        expect(isRetiredPermission('warrant:view')).toBe(true);
        // intel:view:clearance stays visible (relabelled), never retired; warrant:create / manage keep their names.
        expect(['intel:view:clearance', 'warrant:create', 'warrant:manage'].some(isRetiredPermission)).toBe(false);
        expect(isRetiredPermission('gov:view')).toBe(false);
        expect(isRetiredPermission(undefined)).toBe(false);
        expect(withoutRetired(['gov:view', 'gov:issue_orders', 'fleet:view'])).toEqual(['gov:view', 'fleet:view']);
    });
});

describe('the roles editor never shows one', () => {
    it('the catalogue it shows, and the role\'s list, leave them out; the version is over what it shows', async () => {
        const d = await getRoleDetails(ROLE.admin, ORG);
        expect(d.allPermissions.map((p) => p.name)).not.toContain('gov:elected_official');
        expect(d.allPermissions.map((p) => p.name)).not.toContain('gov:issue_orders');
        expect(d.allPermissions).toHaveLength(CATALOGUE.length);
        expect(d.role.permissions).not.toContain('gov:elected_official');
        expect(d.baseVersion).toBe(roleBaseVersion(shown(ROLE.admin)));
    });

    it('the overview counts and reports none', async () => {
        const o = await getRolesOverview(ORG);
        expect(o.catalogueSize).toBe(CATALOGUE.length);
        expect(o.unheld).not.toContain('gov:issue_orders');
        expect(o.soleHeld.map((s) => s.permission)).not.toContain('gov:elected_official');
        expect(o.roles.find((r) => r.id === ROLE.hrLead)?.grantCount).toBe(shown(ROLE.hrLead).length);
    });
});

describe('a save neither shows nor removes one, and refuses to add one', () => {
    it('a save of the shown list keeps the retired grant the role holds', async () => {
        await save(ROLE.hrLead, [...shown(ROLE.hrLead), 'fleet:view']);
        expect(grantNames(store, ROLE.hrLead)).toContain('gov:elected_official');
        expect(grantNames(store, ROLE.hrLead)).toContain('fleet:view');
        const deletes = store.writes().filter((c) => c.table === 'role_permissions' && c.verb === 'delete');
        expect(deletes).toEqual([]);
    });

    it('a save that drops other grants still keeps it', async () => {
        // academy:instruct stays held by the HR Lead, so the drop is allowed (no zero-holder refusal).
        await save(ROLE.recruiters, ['hr:recruiter', 'blueprint:craft']);
        expect(grantNames(store, ROLE.recruiters).sort()).toEqual(['blueprint:craft', 'gov:elected_official', 'hr:recruiter']);
    });

    it('a stale client that still sends a retired name the role holds changes nothing about it', async () => {
        await save(ROLE.hrLead, [...shown(ROLE.hrLead), 'gov:elected_official']);
        expect(grantNames(store, ROLE.hrLead)).toContain('gov:elected_official');
    });

    it('adding one is refused, in words, for the system Admin role too, and nothing is written', async () => {
        const err = await save(ROLE.hrLead, [...shown(ROLE.hrLead), 'gov:issue_orders']).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe("gov:issue_orders is no longer used and can't be given to a role.");
        expect(store.writes()).toEqual([]);
        expect(grantNames(store, ROLE.hrLead)).not.toContain('gov:issue_orders');
    });

    it('the preview refuses adding one too', async () => {
        await expect(previewRolePermissions({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames: ['hr:recruiter', 'gov:issue_orders'], actor: ADMIN_ACTOR }))
            .rejects.toThrow("gov:issue_orders is no longer used and can't be given to a role.");
    });

    it('the member test refuses adding one too, and answers for one the role already holds', async () => {
        await expect(testRoleChange({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames: ['hr:recruiter', 'gov:issue_orders'], targetUserId: 201 }))
            .rejects.toThrow("gov:issue_orders is no longer used and can't be given to a role.");
        const held = await testRoleChange({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames: ['hr:recruiter', 'gov:elected_official'], targetUserId: 201 });
        expect(held.target).toMatchObject({ id: 201, onRole: true });
        expect(store.writes()).toEqual([]);
    });

    it('the escalation check refuses a retired add before the Admin escape, and passes one already held', async () => {
        const sysRoles = await getSystemRoles(ORG);
        const verdict = checkRoleEscalation({
            actorRoleId: ROLE.admin, actorRoleGrants: grantNames(store, ROLE.admin), roleId: ROLE.recruiters,
            currentGrants: ['hr:recruiter'], proposedGrants: ['hr:recruiter', 'gov:issue_orders'], sysRoles,
        });
        expect(verdict).toEqual({ refused: true, reason: 'retired', permissions: ['gov:issue_orders'] });
        expect(checkRoleEscalation({
            actorRoleId: ROLE.admin, actorRoleGrants: [], roleId: ROLE.hrLead,
            currentGrants: ['gov:elected_official'], proposedGrants: ['gov:elected_official'], sysRoles,
        })).toEqual({ refused: false });
    });
});

describe('Repair never gives the Admin role one', () => {
    // The Client role's excess check reads an embed the row store does not model; an org whose Client role holds nothing
    // keeps these tests about the Admin sync.
    beforeEach(() => { store.tables.role_permissions = store.tables.role_permissions.filter((r) => r.role_id !== ROLE.client); });

    it('syncs a missing permission onto Admin, but not a retired one it lacks', async () => {
        store.tables.role_permissions = store.tables.role_permissions.filter((r) => !(r.role_id === ROLE.admin && (r.permission_id === ELECTED || r.permission_id === 18)));
        await repairDatabase(ORG, { id: 131 });
        const adminGrants = grantNames(store, ROLE.admin);
        expect(adminGrants).toContain('fleet:view');
        expect(adminGrants).not.toContain('gov:elected_official');
        expect(adminGrants).not.toContain('gov:issue_orders');
    });

    it('and never takes away one the Admin role holds', async () => {
        await repairDatabase(ORG, { id: 131 });
        expect(grantNames(store, ROLE.admin)).toContain('gov:elected_official');
    });
});

describe('a notice addressed to one reaches nobody', () => {
    it('{ permission: retired } resolves to no one, without reading who holds it', async () => {
        const before = store.calls.length;
        expect(await resolveAudience(ORG, { permission: 'gov:elected_official' })).toEqual([]);
        expect(store.calls.slice(before).filter((c) => c.table === 'role_permissions')).toEqual([]);
        // vacuity: the same audience on a live permission does reach its holders
        expect((await resolveAudience(ORG, { permission: 'hr:admin' })).length).toBeGreaterThan(0);
    });
});
