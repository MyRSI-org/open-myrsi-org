import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { seedRolesOrg, ROLE, P, names } from './fixtures/rolesEditorOrg';

// =============================================================================
// The roles editor's READS
// =============================================================================
// Behavioural: every case runs the real lib/db/rolesEditor.ts against a row-store fake of
// the service client seeded with tests/fixtures/rolesEditorOrg.ts. The fixture's last Admin
// is banned, so the Admin role's grants hold nothing for anybody — every holder count below
// comes from a live, unbanned, non-Client member's role, through the implication ladder.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: unknown) => { h.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
}));
vi.mock('../lib/audit', () => ({
    securityAudit: (f: Record<string, unknown>) => { h.audits.push(f); },
    registerSecurityEventSink: () => undefined,
}));

const {
    getRoleDetails, getRolesOverview, previewRolePermissions, testRoleChange, loadGrantMatrix,
    zeroHolderLosses, roleBaseVersion, RolesMatrixUnavailable, MEMBER_CAP,
} = await import('../lib/db/rolesEditor');
const { SecurityDenial } = await import('../lib/errors');

// getSystemRoles caches per org for five minutes, so every case gets a fresh org id.
let n = 0;
let ORG = '';
let store: RowStore;
beforeEach(() => {
    ORG = `org-rp-${++n}`;
    store = makeRowStore();
    seedRolesOrg(store, ORG);
    h.store = store as unknown as typeof h.store;
    h.broadcasts = [];
    h.audits = [];
});

const ADMIN_ACTOR = { id: 999, roleId: ROLE.admin };
const DISPATCHER_ACTOR = { id: 121, roleId: ROLE.dispatcher };
const recruitersNow = () => names(P.hrRecruiter, P.academyInstruct, P.blueprintCraft);
const preview = (roleId: number, permissionNames: string[], actor: Record<string, unknown> = ADMIN_ACTOR) =>
    previewRolePermissions({ organizationId: ORG, roleId, permissionNames, actor });

describe('the grant matrix', () => {
    it('reads the org whole and counts only live, unbanned, non-Client members', async () => {
        const m = await loadGrantMatrix(ORG);
        expect(m.members.map((x) => x.id)).toEqual([111, 121, 131, 201, 202, 211]); // no Clients, no deleted, no other org
        expect([...m.banned].sort()).toEqual([131, 202]); // the lifted and the expired bans do not count
        expect(m.clientCount).toBe(2);
        expect(m.grants.get(ROLE.recruiters)).toEqual(recruitersNow());
    });

    it('pages past a server row cap instead of stopping at the first short page', async () => {
        store.maxRows = 3;
        const m = await loadGrantMatrix(ORG);
        expect(m.catalogue).toHaveLength(20);
        expect(m.members).toHaveLength(6);
        expect(m.grants.get(ROLE.admin)).toHaveLength(20);
    });

    it('fails CLOSED on a read error', async () => {
        store.fail = (c) => (c.table === 'role_permissions' ? { code: 'XX000', message: 'boom' } : null);
        await expect(loadGrantMatrix(ORG)).rejects.toBeInstanceOf(RolesMatrixUnavailable);
        await expect(preview(ROLE.recruiters, recruitersNow())).rejects.toThrow('Could not check who holds these permissions.');
    });

    it('fails CLOSED when it cannot tell who is banned', async () => {
        store.fail = (c) => (c.table === 'organization_bans' ? { code: 'XX000', message: 'boom' } : null);
        await expect(loadGrantMatrix(ORG)).rejects.toBeInstanceOf(RolesMatrixUnavailable);
    });

    const crowd = (count: number) => {
        for (let i = 0; i < count; i++) {
            store.tables.users.push({ id: 5000 + i, organization_id: ORG, role_id: ROLE.empty, name: 'x', display_name: null, deleted_at: null });
        }
    };

    it('fails CLOSED when a cap is hit, rather than counting a truncated roster', async () => {
        crowd(MEMBER_CAP + 1 - 6); // the fixture's six live, non-Client members make it cap + 1
        await expect(loadGrantMatrix(ORG)).rejects.toBeInstanceOf(RolesMatrixUnavailable);
    });

    it('reads an org of exactly the cap whole', async () => {
        crowd(MEMBER_CAP - 6);
        expect((await loadGrantMatrix(ORG)).members).toHaveLength(MEMBER_CAP);
    });

    it('an org the plans allow still opens: 3,000 members is the pro tier, and enterprise has no limit', async () => {
        // The cap was 2,000, below what the pro tier sells, so a paying org could not open or
        // save any role. It is the roster ceiling now.
        crowd(3000);
        const m = await loadGrantMatrix(ORG);
        expect(m.members).toHaveLength(3006);
        await expect(getRoleDetails(ROLE.empty, ORG)).resolves.toMatchObject({ holderCount: 3000, moreHolders: 2800 });
    });

    it('throws without an org', async () => {
        await expect(loadGrantMatrix('')).rejects.toThrow(/organizationId is required/);
    });
});

describe('the zero-holder rule: refused iff held by >= 1 before and by 0 after', () => {
    it('refuses removing the only holder\'s grant', async () => {
        const m = await loadGrantMatrix(ORG);
        const lost = zeroHolderLosses(m, ROLE.hrLead, names(P.hrAdmin, P.academyManage, P.academyInstruct));
        expect(lost.map((e) => e.name)).toEqual(['gov:manage']);
    });

    it('the Client drift, a banned Admin and deleted members never keep a permission alive', async () => {
        // blueprint:craft is also granted to the Client role (drift) and to the Admin role
        // (whose only live member is banned); Recruiters' 203 is deleted. None of them counts,
        // so 201 is the only holder and removing it is refused.
        const m = await loadGrantMatrix(ORG);
        const lost = zeroHolderLosses(m, ROLE.recruiters, names(P.hrRecruiter, P.academyInstruct));
        expect(lost.map((e) => e.name)).toEqual(['blueprint:craft']);
    });

    it('the ladder keeps hr:recruiter alive through hr:admin', async () => {
        // 201 holds hr:recruiter directly; 211 holds it through hr:admin. Removing it from
        // Recruiters leaves 211, so this is NOT a refusal.
        const m = await loadGrantMatrix(ORG);
        expect(zeroHolderLosses(m, ROLE.recruiters, names(P.academyInstruct, P.blueprintCraft))).toEqual([]);
    });

    it('eligibility refuses a Client on its own, even one that reached the matrix', async () => {
        // The member read already leaves Clients out; the holder rule must not lean on that. A
        // Client on the drifted Client role still keeps nothing alive.
        const m = await loadGrantMatrix(ORG);
        m.members.push({ id: 101, roleId: ROLE.client, label: 'A client' });
        const lost = zeroHolderLosses(m, ROLE.recruiters, names(P.hrRecruiter, P.academyInstruct));
        expect(lost.map((e) => e.name)).toEqual(['blueprint:craft']);
    });

    it('a permission already held by nobody is not a refusal', async () => {
        // fleet:view, admin:user:ban and admin:broadcast:eam have no holder before or after.
        const m = await loadGrantMatrix(ORG);
        expect(zeroHolderLosses(m, ROLE.recruiters, [...recruitersNow(), 'academy:view'])).toEqual([]);
    });

    it('a role with no live, unbanned member can shed anything', async () => {
        const m = await loadGrantMatrix(ORG);
        expect(zeroHolderLosses(m, ROLE.admin, [])).toEqual([]);
    });
});

describe('admin:preview_role_permissions', () => {
    it('separates the grant diff from the capability diff', async () => {
        // Removing academy:instruct from HR Lead changes a row but no capability:
        // academy:manage keeps it.
        const p = await preview(ROLE.hrLead, names(P.hrAdmin, P.govManage, P.academyManage));
        expect(p.grants.removed.map((g) => g.name)).toEqual(['academy:instruct']);
        expect(p.effects).toEqual([]);
        expect(p.impliedNoChange).toEqual([{ permission: 'academy:instruct', by: 'academy:manage' }]);
    });

    // Manage Intelligence includes Verify Intelligence. Unticking Verify on a role that keeps Manage moves nobody, and the
    // editor says Manage still covers it.
    it('unticking intel:verify on a role that keeps intel:manage: nobody loses it, intel:manage covers it', async () => {
        store.tables.permissions.push(
            { id: 31, name: 'intel:verify', description: 'Accept and review intel', category: 'Intel' },
            { id: 32, name: 'intel:manage', description: 'Manage Intel', category: 'Intel' },
        );
        store.tables.role_permissions.push({ role_id: ROLE.hrLead, permission_id: 31 }, { role_id: ROLE.hrLead, permission_id: 32 });
        const keep = names(P.hrAdmin, P.govManage, P.academyManage, P.academyInstruct);
        const p = await preview(ROLE.hrLead, [...keep, 'intel:manage']);
        expect(p.grants.removed.map((g) => g.name)).toEqual(['intel:verify']);
        expect(p.effects).toEqual([]);
        expect(p.impliedNoChange).toEqual([{ permission: 'intel:verify', by: 'intel:manage' }]);
        // Unticking Manage too is a real loss of both.
        const both = await preview(ROLE.hrLead, keep);
        expect(both.impliedNoChange).toEqual([]);
        expect(both.effects.map((e) => [e.permission, e.direction])).toEqual(expect.arrayContaining([['intel:verify', 'lose'], ['intel:manage', 'lose']]));
    });

    it('keys effects on capability: adding hr:admin also gains hr:manager', async () => {
        const p = await preview(ROLE.recruiters, [...recruitersNow(), 'hr:admin']);
        expect(p.grants.added.map((g) => g.name)).toEqual(['hr:admin']);
        expect(p.effects.map((e) => [e.permission, e.direction])).toEqual([['hr:manager', 'gain'], ['hr:admin', 'gain']]);
    });

    it('names the affected members: live, unbanned, never a Client', async () => {
        const p = await preview(ROLE.recruiters, [...recruitersNow(), 'academy:view']);
        expect(p.affected).toEqual({ count: 1, members: [{ id: 201, label: 'Ana' }], more: 0 });
        expect(JSON.stringify(p)).not.toMatch(/99887766/); // no Discord id rides the answer
    });

    it('says who keeps a lost capability, and through which role', async () => {
        const p = await preview(ROLE.recruiters, names(P.academyInstruct, P.blueprintCraft));
        const lose = p.effects.find((e) => e.permission === 'hr:recruiter');
        expect(lose?.direction).toBe('lose');
        expect(lose?.remainingAfter).toEqual({ count: 1, sample: [{ id: 211, label: 'T. Aluko', via: { kind: 'role', roleName: 'HR Lead' } }] });
        expect(p.zeroHolder.refused).toBe(false);
    });

    it('pre-computes the zero-holder refusal and names the permission', async () => {
        const p = await preview(ROLE.hrLead, names(P.hrAdmin, P.academyManage, P.academyInstruct));
        expect(p.zeroHolder).toEqual({ refused: true, permissions: [{ name: 'gov:manage', description: 'Manage Governance' }] });
    });

    it('pre-computes the escalation guard (a Dispatcher making a role tier 4)', async () => {
        const p = await preview(ROLE.recruiters, [...recruitersNow(), 'admin:access'], DISPATCHER_ACTOR);
        expect(p.escalation).toEqual({ refused: true, reason: 'tier', permissions: [] });
        const held = await preview(ROLE.recruiters, [...recruitersNow(), 'fleet:view'], DISPATCHER_ACTOR);
        expect(held.escalation).toEqual({ refused: true, reason: 'not_held', permissions: ['fleet:view'] });
    });

    it('reports a tier change the holders would see', async () => {
        const p = await preview(ROLE.recruiters, [...recruitersNow(), 'request:dispatch']);
        expect(p.tierChange).toEqual({ from: 'Client', to: 'Dispatcher' });
    });

    it('echoes the version the save must carry', async () => {
        const p = await preview(ROLE.recruiters, recruitersNow());
        expect(p.baseVersion).toBe(roleBaseVersion(recruitersNow()));
        expect(p.affected.count).toBe(0); // no change, nobody affected
    });

    it('refuses unknown names with the list, instead of dropping them', async () => {
        await expect(preview(ROLE.recruiters, ['hr:recruiter', 'nope:never', 'nor:this']))
            .rejects.toThrow('Unknown permissions: nope:never, nor:this.');
    });

    // A read never writes a security record (only the save does): a SecurityDenial is what the
    // dispatcher audits, so these refusals must be plain Errors.
    it('refuses the locked Client role, with no security record', async () => {
        const err = await preview(ROLE.client, ['request:create']).catch((e) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe('The Client role is locked and its permissions cannot be changed.');
    });

    it('a role that is gone (or in another org) is not found, with no security record', async () => {
        for (const roleId of [ROLE.foreign, 777]) {
            const err = await preview(roleId, []).catch((e) => e);
            expect(err).not.toBeInstanceOf(SecurityDenial);
            expect(err.message).toBe('Role not found.');
        }
    });
});

describe('admin:test_role_change', () => {
    const test = (targetUserId: number, permissionNames: string[], extra: Record<string, unknown> = {}) =>
        testRoleChange({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames, targetUserId, ...extra });

    it('answers before and after for a member on the role, naming the source', async () => {
        const r = await test(201, names(P.hrRecruiter, P.blueprintCraft, P.academyView));
        expect(r.target).toEqual({ id: 201, label: 'Ana', roleName: 'Recruiters', onRole: true });
        const byName = Object.fromEntries(r.results.map((x) => [x.permission, x]));
        expect(byName['academy:instruct']).toMatchObject({ before: true, after: false, source: 'role' });
        expect(byName['academy:view']).toMatchObject({ before: true, after: true, source: 'role' });
    });

    it('a member on another role is unchanged, and a rung is named as the source', async () => {
        const r = await test(211, recruitersNow(), { permissions: ['hr:recruiter'] });
        expect(r.target.onRole).toBe(false);
        expect(r.results).toEqual([{ permission: 'hr:recruiter', description: 'Manage Recruitment Cases', before: true, after: true, source: 'implied', impliedBy: 'hr:admin' }]);
    });

    it('refuses a member of another org, audited', async () => {
        const err = await test(901, recruitersNow()).catch((e) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.cross_org.denied');
    });

    it('the Client role and a missing role are refused with no security record', async () => {
        const onClient = await testRoleChange({ organizationId: ORG, roleId: ROLE.client, permissionNames: [], targetUserId: 111 }).catch((e) => e);
        expect(onClient).not.toBeInstanceOf(SecurityDenial);
        expect(onClient.message).toMatch(/Client role is locked/);
        const gone = await testRoleChange({ organizationId: ORG, roleId: 777, permissionNames: [], targetUserId: 111 }).catch((e) => e);
        expect(gone).not.toBeInstanceOf(SecurityDenial);
        expect(gone.message).toBe('Role not found.');
    });

    it('refuses a Client and a member who has left', async () => {
        await expect(test(101, recruitersNow())).rejects.toThrow('Clients can\'t be tested here.');
        await expect(test(203, recruitersNow())).rejects.toThrow('That member has left.');
    });

    it('answers for 20 permissions at most', async () => {
        await expect(test(201, recruitersNow(), { permissions: Array.from({ length: 21 }, () => 'hr:recruiter') }))
            .rejects.toThrow('At most 20 permissions.');
    });
});

describe('admin:get_role_details', () => {
    it('adds who is on the role (display names only), the version and the lock', async () => {
        const d = await getRoleDetails(ROLE.recruiters, ORG);
        expect(d.role.permissions).toEqual(recruitersNow());
        expect(d.holderCount).toBe(2); // 201 and the banned 202 are on it; 203 left
        expect(d.holders).toEqual([{ id: 201, label: 'Ana' }, { id: 202, label: 'Discord 202' }]);
        expect(d.baseVersion).toBe(roleBaseVersion(recruitersNow()));
        expect(d.lock).toBeNull();
        expect(d.allPermissions).toHaveLength(20);
    });

    it('the Client role is a count, never names', async () => {
        const d = await getRoleDetails(ROLE.client, ORG);
        expect(d.lock).toBe('client');
        expect(d.holderCount).toBe(2);
        expect(d.holders).toEqual([]);
        expect(d.clientRoleId).toBe(ROLE.client);
    });

    it('a role from another org is not found', async () => {
        await expect(getRoleDetails(ROLE.foreign, ORG)).rejects.toThrow('Role not found');
    });
});

describe('admin:get_roles_overview', () => {
    it('lists the sets and what is held by nobody or by exactly one person', async () => {
        const o = await getRolesOverview(ORG);
        expect(o.catalogueSize).toBe(20);
        expect(o.roles.find((r) => r.id === ROLE.client)).toMatchObject({ lock: 'client', holderCount: 2, grantCount: 2 });
        expect(o.roles.find((r) => r.id === ROLE.recruiters)).toMatchObject({ lock: null, holderCount: 2, grantCount: 3, isSystem: false });
        expect(o.unheld).toEqual(['admin:user:ban', 'request:create', 'admin:broadcast:eam', 'fleet:view']);
        expect(o.soleHeld).toEqual(expect.arrayContaining([
            { permission: 'gov:manage', holder: { id: 211, label: 'T. Aluko' } },
            { permission: 'blueprint:craft', holder: { id: 201, label: 'Ana' } },
        ]));
        expect(JSON.stringify(o)).not.toMatch(/"id":10[12]\b/); // no Client is ever named
    });
});
