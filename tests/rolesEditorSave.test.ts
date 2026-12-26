import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { seedRolesOrg, grantNames, ROLE, P, names } from './fixtures/rolesEditorOrg';

// =============================================================================
// admin:update_role_permissions — the ONE write path for a role's permission set
// =============================================================================
// Behavioural, against the row-store fake seeded with tests/fixtures/rolesEditorOrg.ts. The
// save must refuse, in order: a role outside the org · the locked Client role · unknown names
// · an escalation · a stale editor (409 STALE_PREVIEW) · a save that leaves a permission held
// by nobody (409 ZERO_HOLDER). Then it writes the DIFF, audits once, and tells the holders'
// clients. Also here: the hardened admin:delete_role and admin:promote_user.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    audits: [] as Array<Record<string, unknown>>,
    promoted: [] as Array<[number, string]>,
    settled: [] as string[],
}));

// The row store models no `.not()`. deleteRole's departed-member count asks
// `.not('deleted_at', 'is', null)` (IS NOT NULL), modelled here as a neq on a value no row holds.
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
    broadcastToOrg: (org: unknown, event: string, payload: unknown) => { h.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
}));
// The save settles the org's access asks at once (lib/db/accessAsks.ts; the clock is the guarantee).
vi.mock('../lib/db/accessAsks', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/accessAsks')>()),
    settleAccessAsksAfterChange: async (org: string) => { h.settled.push(org); },
}));
vi.mock('../lib/audit', () => ({
    securityAudit: (f: Record<string, unknown>) => { h.audits.push(f); },
    registerSecurityEventSink: () => undefined,
}));
// promoteUserToMember's own body (its target guard, member cap, Discord push) runs for real in
// tests/promoteUserTarget.test.ts. Here: the handler reaches it with no actor-tier check.
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    promoteUserToMember: async (userId: number, organizationId: string) => { h.promoted.push([userId, organizationId]); },
}));

// The handler (and with it the lib/db barrel) FIRST: users.ts's import graph reaches the barrel
// (lib/secrets.ts), so whichever loads first decides whether the barrel sees the mocked
// promoteUserToMember.
const { adminActions } = await import('../api/actions/admin');
const { updateRolePermissions, roleBaseVersion } = await import('../lib/db/rolesEditor');
const { deleteRole, addRole, updateRole } = await import('../lib/db/system');
const { SecurityDenial, RenderableDenial, CLIENT_ROLE_UNPLACED_WORDS } = await import('../lib/errors');

let n = 0;
let ORG = '';
let store: RowStore;
beforeEach(() => {
    ORG = `org-rs-${++n}`;
    store = makeRowStore();
    seedRolesOrg(store, ORG);
    h.store = store as unknown as typeof h.store;
    h.broadcasts = [];
    h.audits = [];
    h.promoted = [];
    h.settled = [];
});

const ADMIN_ACTOR = { id: 999, roleId: ROLE.admin };
const DISPATCHER_ACTOR = { id: 121, roleId: ROLE.dispatcher };
const recruitersNow = () => names(P.hrRecruiter, P.academyInstruct, P.blueprintCraft);
const version = (roleId: number) => roleBaseVersion(grantNames(store, roleId));
const save = (roleId: number, permissionNames: string[], actor: Record<string, unknown> = ADMIN_ACTOR, baseVersion: unknown = version(roleId)) =>
    updateRolePermissions(roleId, permissionNames, ORG, { actor, baseVersion });
const rpWrites = () => store.writes().filter((c) => c.table === 'role_permissions');
const events = () => h.broadcasts.map((b) => b.event);

describe('the refusals, in order', () => {
    it('a role from another org is refused, audited, and nothing is written', async () => {
        const err = await save(ROLE.foreign, []).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toMatch(/does not belong to your organization/);
        expect(store.writes()).toEqual([]);
    });

    it('the Client role is locked — an audited SecurityDenial, never a bare Error', async () => {
        const err = await save(ROLE.client, ['request:create', 'academy:instruct']).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.role_escalation.denied');
        expect(err.message).toMatch(/Client role is locked/);
        expect(store.writes()).toEqual([]);
    });

    it('a renamed system Client (the role left of four) is still placed, so still locked', async () => {
        (store.tables.roles as Array<Record<string, unknown>>).find((r) => r.id === ROLE.client)!.name = 'Customers';
        const err = await save(ROLE.client, ['request:create', 'academy:instruct']).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toMatch(/Client role is locked/);
        expect(store.writes()).toEqual([]);
    });

    it('a role merely NAMED Client is not locked — the lock keys on the system role id', async () => {
        store.tables.roles.push({ id: 24, organization_id: ORG, name: 'Client', description: null, is_system: false });
        await expect(save(24, ['fleet:view'])).resolves.toEqual({ affectedCount: 0, baseVersion: roleBaseVersion(['fleet:view']) });
        expect(grantNames(store, 24)).toEqual(['fleet:view']);
    });

    it('a system Client that cannot be placed (renamed beside another renamed seeded role, or two) refuses every save (503, in words), nothing written', async () => {
        const roles = store.tables.roles as Array<Record<string, unknown>>;
        const unplaced = [
            // Renamed alone it is still placed (the role left of four); beside a renamed Member it is not.
            () => { roles.find((r) => r.id === ROLE.client)!.name = 'Customers'; roles.find((r) => r.id === ROLE.member)!.name = 'Crew'; },
            () => { roles.find((r) => r.id === ROLE.client)!.name = 'Client'; roles.push({ id: 25, organization_id: ORG, name: 'Client', description: null, is_system: true }); },
        ];
        for (const unplace of unplaced) {
            unplace();
            for (const roleId of [ROLE.client, ROLE.member]) {
                const err = await save(roleId, ['request:create', 'academy:instruct']).catch((e) => e);
                expect(err).toBeInstanceOf(RenderableDenial);
                expect(err).toMatchObject({ message: CLIENT_ROLE_UNPLACED_WORDS, httpStatus: 503, clientCode: 'CLIENT_ROLE_UNPLACED' });
            }
        }
        expect(store.writes()).toEqual([]);
    });

    it('unknown names are refused with the list — never silently dropped', async () => {
        await expect(save(ROLE.recruiters, [...recruitersNow(), 'nope:never']))
            .rejects.toThrow('Unknown permission: nope:never.');
        expect(store.writes()).toEqual([]);
    });

    it('a stale editor is refused with 409 STALE_PREVIEW, and nothing is written', async () => {
        const err = await save(ROLE.recruiters, [...recruitersNow(), 'academy:view'], ADMIN_ACTOR, roleBaseVersion(['hr:recruiter'])).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('STALE_PREVIEW');
        expect(err.httpStatus).toBe(409);
        expect(err.message).toBe('This role changed while you were editing. Reload and try again.');
        expect(store.writes()).toEqual([]);
    });

    it('a save without a version is refused the same way', async () => {
        const err = await save(ROLE.recruiters, recruitersNow(), ADMIN_ACTOR, null).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('STALE_PREVIEW');
    });

    it('a save that leaves a permission held by nobody is refused with 409 ZERO_HOLDER, naming it', async () => {
        const err = await save(ROLE.hrLead, names(P.hrAdmin, P.academyManage, P.academyInstruct)).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('ZERO_HOLDER');
        expect(err.httpStatus).toBe(409);
        expect(err.message).toBe('Nobody else has Manage Governance. Give it to another role first.');
        expect(err.clientData).toEqual({ permissions: [{ name: 'gov:manage', description: 'Manage Governance' }] });
        expect(store.writes()).toEqual([]);
    });

    it('names the first lost permission by its label, and counts the rest', async () => {
        // Removing hr:admin from HR Lead loses hr:manager (held only through hr:admin) and
        // hr:admin itself; removing gov:manage too loses a third.
        const one = await save(ROLE.hrLead, names(P.govManage, P.academyManage, P.academyInstruct)).catch((e) => e);
        expect(one.message).toBe('Nobody else has Manage HR Department or 1 other permission. Give them to another role first.');
        const two = await save(ROLE.hrLead, names(P.academyManage, P.academyInstruct)).catch((e) => e);
        expect(two.message).toBe('Nobody else has Manage HR Department or 2 other permissions. Give them to another role first.');
        expect(store.writes()).toEqual([]);
    });

    it('the Client drift, the banned Admin and deleted members do not count as holders', async () => {
        // 201 is blueprint:craft's only holder: the Client role's drifted grant, the banned
        // Admin (131) and the deleted 203 must not keep it alive.
        const err = await save(ROLE.recruiters, names(P.hrRecruiter, P.academyInstruct)).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('ZERO_HOLDER');
    });

    it('An office that grants the permission does not keep it alive — the rule counts ROLE holders only', async () => {
        // Office grants are ON, blueprint:craft is released, and member 111 sits in an office that grants it: they hold it
        // at the gate. A seat ends with a term, so it is never the holder a role's last grant may be taken away against.
        store.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['blueprint:craft'], updated_at: '2026-10-01T00:00:00+00:00' }];
        store.tables.government_positions = [{ id: 60, organization_id: ORG, name: 'Master Crafter', archived_at: null, permissions_granted: ['blueprint:craft'] }];
        store.tables.government_position_holders = [{ id: 600, organization_id: ORG, position_id: 60, user_id: 111, ended_at: null, term_ends_at: null }];
        const err = await save(ROLE.recruiters, names(P.hrRecruiter, P.academyInstruct)).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('ZERO_HOLDER');
        expect(store.writes()).toEqual([]);
        // It never even looks at the offices.
        const touched = new Set(store.calls.map((c) => c.table));
        for (const t of ['office_grant_policy', 'government_positions', 'government_position_holders']) expect(touched.has(t), t).toBe(false);
    });

    it('the ladder counts: hr:admin keeps hr:recruiter alive, so the save goes through', async () => {
        await expect(save(ROLE.recruiters, names(P.academyInstruct, P.blueprintCraft))).resolves.toMatchObject({ affectedCount: 1 });
        expect(grantNames(store, ROLE.recruiters)).toEqual(['academy:instruct', 'blueprint:craft']);
    });

    it('a permission already held by nobody does not block an unrelated save', async () => {
        // fleet:view / admin:user:ban / admin:broadcast:eam are held by nobody before and after.
        await expect(save(ROLE.recruiters, [...recruitersNow(), 'academy:view'])).resolves.toMatchObject({ affectedCount: 1 });
    });
});

describe('the escalation guard, rebuilt', () => {
    it('checks ADDED grants only: re-saving a role that holds what the actor lacks is fine', async () => {
        // The Dispatcher role lacks hr:recruiter and blueprint:craft, which Recruiters keeps.
        // The old rule checked every retained grant and refused this.
        await expect(save(ROLE.recruiters, [...recruitersNow(), 'academy:view'], DISPATCHER_ACTOR)).resolves.toMatchObject({ affectedCount: 1 });
    });

    it('judges the actor\'s ROLE grants — a permission claimed on the session is not enough', async () => {
        const actor = { ...DISPATCHER_ACTOR, permissions: ['fleet:view', 'admin:config:roles'] };
        const err = await save(ROLE.recruiters, [...recruitersNow(), 'fleet:view'], actor).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.role_escalation.denied');
        expect(err.message).toBe('You can\'t grant a permission you don\'t have: View Fleet.');
        expect(store.writes()).toEqual([]);
    });

    it('an added grant must be held EXACTLY: a higher rung of the ladder is not enough', async () => {
        // The Member role holds intel:view:clearance, which satisfies intel:view through the
        // ladder, but the roster's clearance visibility asks intel:view literally, so granting it
        // would hand Recruiters what the editor's own role cannot see.
        const MEMBER_ACTOR = { id: 111, roleId: ROLE.member };
        const err = await save(ROLE.recruiters, [...recruitersNow(), 'intel:view'], MEMBER_ACTOR).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe('You can\'t grant a permission you don\'t have: View Intel.');
        expect(store.writes()).toEqual([]);
        // …while a grant the editor's role holds exactly goes through.
        await expect(save(ROLE.recruiters, [...recruitersNow(), 'intel:view:clearance'], MEMBER_ACTOR)).resolves.toMatchObject({ affectedCount: 1 });
        // …and the Dispatcher role, which holds intel:view itself, can grant it.
        await expect(save(ROLE.hrLead, [...grantNames(store, ROLE.hrLead), 'intel:view'], DISPATCHER_ACTOR)).resolves.toMatchObject({ affectedCount: 1 });
    });

    it('refuses a save that would lift the role to the actor\'s tier or above', async () => {
        // The Dispatcher system role holds admin:access, so (a) passes; the proposed tier is 4.
        const err = await save(ROLE.recruiters, [...recruitersNow(), 'admin:access'], DISPATCHER_ACTOR).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.role_escalation.denied');
        expect(err.message).toBe('You can\'t change a permission set at your level or above.');
        expect(store.writes()).toEqual([]);
    });

    it('refuses editing a role at or above the actor\'s tier, their own included', async () => {
        await expect(save(ROLE.dispatcher, grantNames(store, ROLE.dispatcher), DISPATCHER_ACTOR))
            .rejects.toThrow('You can\'t change a permission set at your level or above.');
        await expect(save(ROLE.admin, [], DISPATCHER_ACTOR)).rejects.toThrow('You can\'t change a permission set at your level or above.');
    });

    it('the Member role is judged by what it would be granted, not only by its slot', async () => {
        // The slot kept the Member role at tier 2 whatever it held, so a Dispatcher-role editor
        // could hand every Member admin:access, request:dispatch or request:triage at once.
        for (const tierInput of ['admin:access', 'request:dispatch', 'request:triage']) {
            const err = await save(ROLE.member, [...grantNames(store, ROLE.member), tierInput], DISPATCHER_ACTOR).catch((e) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect(err.message).toBe('You can\'t change a permission set at your level or above.');
        }
        expect(store.writes()).toEqual([]);
        // A grant the editor holds that is no tier input still goes on the Member role.
        await expect(save(ROLE.member, [...grantNames(store, ROLE.member), 'intel:view'], DISPATCHER_ACTOR)).resolves.toMatchObject({ affectedCount: 1 });
        expect(grantNames(store, ROLE.member)).toContain('intel:view');
    });

    it('a custom role NAMED Admin gets no escape', async () => {
        store.tables.roles.push({ id: 23, organization_id: ORG, name: 'Admin', description: null, is_system: false });
        store.tables.role_permissions.push({ role_id: 23, permission_id: P.configRoles });
        await expect(save(ROLE.recruiters, [...recruitersNow(), 'fleet:view'], { id: 5, roleId: 23 }))
            .rejects.toThrow('You can\'t grant a permission you don\'t have: View Fleet.');
    });
});

describe('the write', () => {
    it("A save that lands settles the org's access asks once; a refused save settles nothing", async () => {
        await expect(save(ROLE.recruiters, recruitersNow(), ADMIN_ACTOR, 'stale')).rejects.toThrow();
        expect(h.settled).toEqual([]);
        await save(ROLE.recruiters, names(P.hrRecruiter, P.blueprintCraft, P.academyView));
        expect(h.settled).toEqual([ORG]);
    });

    it('writes the DIFF — inserts what was added, deletes what was removed, touches nothing else', async () => {
        // Remove academy:instruct (211 keeps it through academy:manage), add academy:view.
        await save(ROLE.recruiters, names(P.hrRecruiter, P.blueprintCraft, P.academyView));
        const writes = rpWrites();
        expect(writes.map((w) => w.verb)).toEqual(['insert', 'delete']);
        expect(writes[0].rows).toEqual([{ role_id: ROLE.recruiters, permission_id: P.academyView }]);
        expect(writes[1].preds).toEqual([
            { op: 'eq', col: 'role_id', val: ROLE.recruiters },
            { op: 'in', col: 'permission_id', val: [P.academyInstruct] },
        ]);
        expect(grantNames(store, ROLE.recruiters)).toEqual(['academy:view', 'blueprint:craft', 'hr:recruiter']);
        expect(grantNames(store, ROLE.hrLead)).toEqual(['academy:instruct', 'academy:manage', 'gov:manage', 'hr:admin']);
    });

    it('a failed insert stops the save before anything is removed', async () => {
        store.fail = (c) => (c.table === 'role_permissions' && c.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await expect(save(ROLE.recruiters, names(P.hrRecruiter, P.blueprintCraft, P.academyView))).rejects.toThrow('Could not save the role.');
        expect(rpWrites().map((w) => w.verb)).toEqual(['insert']);
        expect(grantNames(store, ROLE.recruiters)).toEqual(['academy:instruct', 'blueprint:craft', 'hr:recruiter']);
        expect(h.audits.filter((a) => a.event === 'authz.role_permissions.changed')).toEqual([]);
    });

    // A delete that fails after the insert landed leaves the UNION of both versions.
    const swap = () => save(ROLE.recruiters, names(P.hrRecruiter, P.blueprintCraft, P.academyView)); // -academy:instruct +academy:view
    const isRemoveDelete = (c: { table: string; verb: string; preds: Array<{ col: string; val: unknown }> }) =>
        c.table === 'role_permissions' && c.verb === 'delete'
        && c.preds.some((p) => p.col === 'permission_id' && JSON.stringify(p.val) === JSON.stringify([P.academyInstruct]));

    it('a failed delete puts the pre-save set back, then refuses, with no audit and no fan-out', async () => {
        store.fail = (c) => (isRemoveDelete(c) ? { code: 'XX000', message: 'boom' } : null);
        await expect(swap()).rejects.toThrow('Could not save the role.');
        expect(grantNames(store, ROLE.recruiters)).toEqual([...recruitersNow()].sort());
        const writes = rpWrites();
        expect(writes.map((w) => w.verb)).toEqual(['insert', 'delete', 'delete']);
        expect(writes[2].preds).toEqual([
            { op: 'eq', col: 'role_id', val: ROLE.recruiters },
            { op: 'in', col: 'permission_id', val: [P.academyView] },
        ]);
        expect(h.audits).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('when putting it back fails too, the live union is audited as partial and the holders are told', async () => {
        store.fail = (c) => (c.table === 'role_permissions' && c.verb === 'delete' ? { code: 'XX000', message: 'boom' } : null);
        await expect(swap()).rejects.toThrow('Could not save the role.');
        expect(grantNames(store, ROLE.recruiters)).toEqual(['academy:instruct', 'academy:view', 'blueprint:craft', 'hr:recruiter']);
        expect(h.audits).toEqual([{
            event: 'authz.role_permissions.changed', outcome: 'partial', organizationId: ORG, actorUserId: 999,
            roleId: ROLE.recruiters, addedCount: 1, removedCount: 0, removeFailedCount: 1, affectedCount: 1,
        }]);
        expect(h.broadcasts).toEqual([
            { org: ORG, event: 'reference_update', payload: {} },
            { org: ORG, event: 'user_update', payload: { userId: 201 } },
        ]);
    });

    it('a failed delete with nothing inserted changed nothing: no rollback, no audit', async () => {
        store.fail = (c) => (c.table === 'role_permissions' && c.verb === 'delete' ? { code: 'XX000', message: 'boom' } : null);
        await expect(save(ROLE.recruiters, names(P.hrRecruiter, P.blueprintCraft))).rejects.toThrow('Could not save the role.');
        expect(rpWrites().map((w) => w.verb)).toEqual(['delete']);
        expect(h.audits).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('emits exactly one success audit, with ids and counts only', async () => {
        await save(ROLE.recruiters, names(P.hrRecruiter, P.blueprintCraft, P.academyView));
        expect(h.audits).toEqual([{
            event: 'authz.role_permissions.changed', outcome: 'allowed', organizationId: ORG, actorUserId: 999,
            roleId: ROLE.recruiters, addedCount: 1, removedCount: 1, affectedCount: 1,
        }]);
    });

    it('returns the role\'s new version, and the old one is stale after the save', async () => {
        const before = version(ROLE.recruiters);
        const next = names(P.hrRecruiter, P.blueprintCraft, P.academyView);
        const result = await save(ROLE.recruiters, next, ADMIN_ACTOR, before);
        expect(result).toEqual({ affectedCount: 1, baseVersion: roleBaseVersion(next) });
        const again = await save(ROLE.recruiters, recruitersNow(), ADMIN_ACTOR, before).catch((e) => e);
        expect(again.clientCode).toBe('STALE_PREVIEW');
    });

    it('a no-change save writes, audits and emits nothing', async () => {
        await expect(save(ROLE.recruiters, recruitersNow())).resolves.toEqual({ affectedCount: 0, baseVersion: version(ROLE.recruiters) });
        expect(store.writes()).toEqual([]);
        expect(h.audits).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });
});

describe('the fan-out', () => {
    it('tells each affected member (live, unbanned) by id, and refreshes the role list', async () => {
        await save(ROLE.recruiters, [...recruitersNow(), 'academy:view']);
        expect(h.broadcasts).toEqual([
            { org: ORG, event: 'reference_update', payload: {} },
            { org: ORG, event: 'user_update', payload: { userId: 201 } },
        ]);
    });

    const crowd = (count: number) => {
        for (let i = 0; i < count; i++) {
            store.tables.users.push({ id: 3000 + i, organization_id: ORG, role_id: ROLE.empty, name: `m${i}`, display_name: null, deleted_at: null });
        }
    };

    it('25 affected: one id-only event each', async () => {
        crowd(25);
        await save(ROLE.empty, ['fleet:view']);
        const updates = h.broadcasts.filter((b) => b.event === 'user_update');
        expect(updates).toHaveLength(25);
        expect(updates.every((u) => Object.keys(u.payload as object).join() === 'userId')).toBe(true);
    });

    it('26 affected: one bulk event', async () => {
        crowd(26);
        await save(ROLE.empty, ['fleet:view']);
        expect(h.broadcasts.filter((b) => b.event === 'user_update')).toEqual([{ org: ORG, event: 'user_update', payload: { bulk: true, count: 26 } }]);
    });

    it('fails closed with no org and emits nothing', async () => {
        await expect(updateRolePermissions(ROLE.recruiters, [], undefined, { actor: ADMIN_ACTOR, baseVersion: 'x' }))
            .rejects.toThrow(/organizationId is required/);
        expect(events()).toEqual([]);
    });
});

describe('admin:delete_role — refused while live members hold the role', () => {
    it('refuses in plain words, counting a banned member (they are still on it), and deletes nothing', async () => {
        await expect(deleteRole(ROLE.recruiters, ORG)).rejects.toThrow('Move its 2 members to another permission set first.');
        expect(store.writes()).toEqual([]);
    });

    it('one member reads in the singular', async () => {
        await expect(deleteRole(ROLE.hrLead, ORG)).rejects.toThrow('Move its 1 member to another permission set first.');
    });

    it('deletes a role nobody holds, and says so', async () => {
        await deleteRole(ROLE.empty, ORG);
        expect(store.tables.roles.some((r) => r.id === ROLE.empty)).toBe(false);
        expect(events()).toEqual(['reference_update']);
    });

    const fkBlocked = (c: { table: string; verb: string }) => (c.table === 'roles' && c.verb === 'delete' ? { code: '23503', message: 'fk' } : null);

    it('a delete blocked by members who left says so', async () => {
        // deleteUser keeps role_id on a departed member's row: the live count is 0, the roster
        // shows nobody, and the FK still blocks the delete.
        store.tables.users.push({ id: 204, organization_id: ORG, role_id: ROLE.empty, name: 'Deleted User', display_name: null, deleted_at: '2026-09-01T00:00:00.000Z' });
        store.fail = fkBlocked;
        await expect(deleteRole(ROLE.empty, ORG)).rejects.toThrow('Members who left are still on this permission set.');
        expect(events()).toEqual([]);
    });

    it('a delete blocked by anything else says the role is still in use', async () => {
        // A departed member of ANOTHER org on this role id is not this org's to explain.
        store.tables.users.push({ id: 905, organization_id: `${ORG}-b`, role_id: ROLE.empty, name: 'x', display_name: null, deleted_at: '2026-09-01T00:00:00.000Z' });
        store.fail = fkBlocked;
        await expect(deleteRole(ROLE.empty, ORG)).rejects.toThrow('This permission set is still in use.');
        expect(events()).toEqual([]);
    });

    it('any other delete failure is reported in plain words', async () => {
        store.fail = (c) => (c.table === 'roles' && c.verb === 'delete' ? { code: 'XX000', message: 'boom' } : null);
        await expect(deleteRole(ROLE.empty, ORG)).rejects.toThrow('Could not delete the permission set.');
        expect(events()).toEqual([]);
    });

    it('a count that cannot be read refuses rather than deletes', async () => {
        store.fail = (c) => (c.table === 'users' && c.head ? { code: 'XX000', message: 'boom' } : null);
        await expect(deleteRole(ROLE.empty, ORG)).rejects.toThrow('Could not check who holds this permission set.');
        expect(store.writes()).toEqual([]);
    });

    it('still refuses a system role', async () => {
        await expect(deleteRole(ROLE.member, ORG)).rejects.toThrow('A built-in permission set can’t be deleted.');
    });

    it('the handler goes through the same checks', async () => {
        await expect(adminActions['admin:delete_role']({ roleId: ROLE.recruiters, organizationId: ORG }))
            .rejects.toThrow('Move its 2 members to another permission set first.');
    });
});

// The console's Permission sets page says these in the server's words, so they say "permission set" — and a write that
// failed says so: add and update used to ignore their errors, so a refused insert toasted "Permission set created" over
// nothing.
describe('admin:add_role / admin:update_role — a write that failed says so, in the console\'s words', () => {
    it('a new set is created with its name trimmed, and the change is broadcast', async () => {
        await addRole({ name: '  Quartermasters  ', description: 'Stores' } as never, ORG);
        expect(store.tables.roles.some((r) => r.name === 'Quartermasters' && r.organization_id === ORG)).toBe(true);
        expect(events()).toEqual(['reference_update']);
    });

    it('a refused insert is said, and nothing is broadcast', async () => {
        store.fail = (c) => (c.table === 'roles' && c.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await expect(addRole({ name: 'Quartermasters' } as never, ORG)).rejects.toThrow('Could not create the permission set.');
        expect(events()).toEqual([]);
    });

    it('a blank name is refused before anything is written', async () => {
        await expect(addRole({ name: '   ' } as never, ORG)).rejects.toThrow('A permission set needs a name.');
        await expect(updateRole({ id: ROLE.recruiters, name: ' ' } as never, ORG)).rejects.toThrow('A permission set needs a name.');
        expect(store.writes()).toEqual([]);
    });

    it('a refused update is said, and nothing is broadcast', async () => {
        store.fail = (c) => (c.table === 'roles' && c.verb === 'update' ? { code: 'XX000', message: 'boom' } : null);
        await expect(updateRole({ id: ROLE.recruiters, name: 'Hiring', description: null } as never, ORG)).rejects.toThrow('Could not save the permission set.');
        expect(events()).toEqual([]);
    });

    it('a built-in set keeps its name; its description can change', async () => {
        await expect(updateRole({ id: ROLE.member, name: 'Crew' } as never, ORG)).rejects.toThrow('A built-in permission set keeps its name.');
        await updateRole({ id: ROLE.member, name: 'Member', description: 'Everyone who flies' } as never, ORG);
        expect(store.tables.roles.find((r) => r.id === ROLE.member)?.description).toBe('Everyone who flies');
    });

    it('another org\'s set is not this org\'s to rename', async () => {
        // Another org's set and a missing one answer the ONE 404, not words of their own.
        await expect(updateRole({ id: ROLE.foreign, name: 'Mine' } as never, ORG)).rejects.toThrow('That is no longer available.');
        expect(store.tables.roles.find((r) => r.id === ROLE.foreign)?.name).toBe('Theirs');
    });
});

// The promote, like the hire's, moves a person's role, so a promoter on a tier-1 role may not promote a Client, their
// peer (tests/tierRuleOnPeople.test.ts holds every wire).
describe('admin:promote_user under the tier rule', () => {
    const promote = (user: Record<string, unknown>) =>
        adminActions['admin:promote_user']({ targetUserId: 101, organizationId: ORG, user } as never);

    it('a promoter on a tier-1 role is refused, and nothing is promoted', async () => {
        // Recruiters (201) has no tier input: tier 1, the Client's own. The permission map already
        // required admin:user:update_role to reach the handler.
        await expect(promote({ id: 201, roleId: ROLE.recruiters, permissions: ['admin:user:update_role'] }))
            .rejects.toThrow("You can't change the role of someone at or above your own level.");
        expect(h.promoted).toEqual([]);
    });
    it('a Dispatcher promotes', async () => {
        // The Member set given holds nothing the promoter's role lacks (the seeded Dispatcher holds every Member
        // grant; this fixture's Dispatcher is given the two it is missing).
        for (const permission_id of [P.toggleDuty, P.intelViewClearance]) store.tables.role_permissions.push({ role_id: ROLE.dispatcher, permission_id });
        await promote({ id: 121, roleId: ROLE.dispatcher, permissions: ['admin:user:update_role'] });
        expect(h.promoted).toEqual([[101, ORG]]);
    });
});
