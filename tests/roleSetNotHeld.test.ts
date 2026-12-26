// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The roles editor's not_held rule, applied to the set GIVEN (lib/db/users.ts assertSetGrantsHeld)
// =============================================================================
// The tier (tierOfGrants) reads four names, so a custom set carrying hr:admin, gov:manage or academy:manage and none of
// them is tier 1: any holder of admin:user:update_role above the Client tier could put a Client of theirs on it. A member
// who is not on the org's system Admin ROLE ID now gives a set only when every permission it holds is held EXACTLY by their
// own ROLE (an office grant never counts, the implication ladder never counts), on every wire that gives one: the record's
// role picker, the bulk set, the bulk promote, the promote, the hire, the Discord role-mapping write and the Discord sync.
// The system Client set is the floor and is never judged here. Behavioural: the real handlers against the row-store fake
// (tests/fixtures/departureWorld.ts: 111 a Member, 121 a Dispatcher holding every Member grant, 101 and 102 Clients,
// 211 on HR Lead, 133 an Admin).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    updateOrgMemberCount: async () => undefined,
    getTierLimits: async () => ({ max: null }),
    calculateMemberCount: async () => 1,
    promoteCapOf: async () => ({ limit: null, tier: 'pro' }),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    // The hire's ROLE check passes for every hirer here: this file is about the set the hire gives.
    userHoldsPermission: async () => true,
}));
const guildRoles = new Map<number, string[]>();
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    pushDiscordRolesForUser: () => Promise.resolve(),
    getDiscordMember: async (discordId: string) => ({
        roles: guildRoles.get(Number(String(discordId).replace('99887766', ''))) ?? [],
        user: { id: '1', username: 'x', global_name: 'x', avatar: null },
    }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world: W } = await import('./fixtures/departureWorld');
const { ROLE, P } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { SET_NOT_HELD_WORDS, setGrantsNotHeld, judgeMappedRoleMove } = await import('../lib/db/users');
const { updateApplicationStatus } = await import('../lib/db/hr');
const { SecurityDenial } = await import('../lib/errors');
const { ApplicationStatus } = await import('../types');

let n = 0;
let ORG = '';
/** A custom set at the Dispatcher's tier (request:dispatch) that holds none of the Member set's grants. */
const DESK = 23;
beforeEach(() => {
    ORG = `org-notheld-${++n}`;
    resetWorld(ORG);
    W.store.tables.roles.push({ id: DESK, organization_id: ORG, name: 'Desk', description: null, is_system: false });
    W.store.tables.role_permissions.push({ role_id: DESK, permission_id: P.requestDispatch });
    guildRoles.clear();
});

const ROLE_PERMS = ['admin:user:update', 'admin:user:update_role'];
const actor = (id: number, permissions: string[] = ROLE_PERMS) => ({ id, roleId: user(id).role_id as number, permissions });
const roleOf = (id: number) => user(id).role_id;
const onDesk = (id: number) => { user(id).role_id = DESK; };

async function refusedNotHeld(p: Promise<unknown>, names?: string[]): Promise<void> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecurityDenial);
    expect((err as Error).message.startsWith(SET_NOT_HELD_WORDS)).toBe(true);
    expect(err).toMatchObject({ clientCode: 'ROLE_SET_NOT_HELD', httpStatus: 403, auditEvent: 'authz.role_escalation.denied' });
    for (const name of names ?? []) expect((err as Error).message).toContain(name);
}

describe('the record\'s role picker (admin:update_user with a role)', () => {
    it('a Member holding admin:user:update_role may not put a Client on HR Lead (a tier-1 set holding hr:admin)', async () => {
        await refusedNotHeld(adminActions['admin:update_user']({ targetUserId: 101, roleId: ROLE.hrLead, organizationId: ORG, user: actor(111) } as never), ['Full HR Administration']);
        expect(roleOf(101)).toBe(ROLE.client);
    });
    it('nor a Dispatcher', async () => {
        await refusedNotHeld(adminActions['admin:update_user']({ targetUserId: 102, roleId: ROLE.hrLead, organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(102)).toBe(ROLE.client);
    });
    it('an office grant does not count: the actor object holding every HR Lead permission is still refused', async () => {
        const resolved = [...ROLE_PERMS, 'hr:admin', 'gov:manage', 'academy:manage', 'academy:instruct'];
        await refusedNotHeld(adminActions['admin:update_user']({ targetUserId: 101, roleId: ROLE.hrLead, organizationId: ORG, user: actor(121, resolved) } as never));
        expect(roleOf(101)).toBe(ROLE.client);
    });
    it('the system Admin by role id gives any set', async () => {
        await adminActions['admin:update_user']({ targetUserId: 101, roleId: ROLE.hrLead, organizationId: ORG, user: actor(133) } as never);
        expect(roleOf(101)).toBe(ROLE.hrLead);
    });
    it('a set whose every grant the actor\'s role holds is given', async () => {
        await adminActions['admin:update_user']({ targetUserId: 101, roleId: ROLE.member, organizationId: ORG, user: actor(121) } as never);
        expect(roleOf(101)).toBe(ROLE.member);
    });
    it('the Client set is the floor: given though it holds a grant the actor lacks (blueprint:craft)', async () => {
        await adminActions['admin:update_user']({ targetUserId: 111, roleId: ROLE.client, organizationId: ORG, user: actor(121) } as never);
        expect(roleOf(111)).toBe(ROLE.client);
    });
});

describe('the bulk set (admin:bulk_set_role)', () => {
    it('refuses the batch whole, nothing written', async () => {
        await refusedNotHeld(adminActions['admin:bulk_set_role']({ targetUserIds: [111], roleId: ROLE.hrLead, organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(111)).toBe(ROLE.member);
    });
});

describe('the Member set given by an actor whose role lacks its grants', () => {
    it('the promote (admin:promote_user)', async () => {
        onDesk(121);
        await refusedNotHeld(adminActions['admin:promote_user']({ targetUserId: 101, organizationId: ORG, user: actor(121) } as never), ['Toggle Duty']);
        expect(roleOf(101)).toBe(ROLE.client);
    });
    it('the bulk promote (admin:bulk_promote_users)', async () => {
        onDesk(121);
        await refusedNotHeld(adminActions['admin:bulk_promote_users']({ targetUserIds: [101, 102], organizationId: ORG, user: actor(121) } as never));
        expect([roleOf(101), roleOf(102)]).toEqual([ROLE.client, ROLE.client]);
    });
    it("the hire's promote: refused before the status is written", async () => {
        onDesk(121);
        W.store.tables.hr_applications = [{ id: 'app-1', organization_id: ORG, linked_user_id: 101, status: ApplicationStatus.Interviewing }];
        await refusedNotHeld(updateApplicationStatus('app-1', ApplicationStatus.Hired, 'welcome', 121, ORG));
        expect(W.store.tables.hr_applications[0].status).toBe(ApplicationStatus.Interviewing);
        expect(roleOf(101)).toBe(ROLE.client);
    });
    it('once the role holds every Member grant, each of them moves the Client', async () => {
        onDesk(121);
        for (const permission_id of [P.requestAccept, P.toggleDuty, P.academyView, P.intelViewClearance]) {
            W.store.tables.role_permissions.push({ role_id: DESK, permission_id });
        }
        await adminActions['admin:promote_user']({ targetUserId: 101, organizationId: ORG, user: actor(121) } as never);
        expect(roleOf(101)).toBe(ROLE.member);
        W.store.tables.hr_applications = [{ id: 'app-2', organization_id: ORG, linked_user_id: 102, status: ApplicationStatus.Interviewing }];
        await updateApplicationStatus('app-2', ApplicationStatus.Hired, 'welcome', 121, ORG);
        expect(roleOf(102)).toBe(ROLE.member);
    });
});

describe('the Discord role-mapping write and the sync', () => {
    const STAFF = '444444444444444444';
    it('a mapping onto a set holding permissions the writer\'s role lacks is refused (admin:update_rank_mapping)', async () => {
        W.store.tables.rank_mappings = [];
        await refusedNotHeld(adminActions['admin:update_rank_mapping']({ discordRoleId: STAFF, rankId: '', roleId: String(ROLE.hrLead), organizationId: ORG, user: actor(121, [...ROLE_PERMS, 'admin:config:discord']) } as never));
        expect(W.store.tables.rank_mappings).toEqual([]);
    });
    it('a mapping saved before the rule moves nobody onto such a set (judgeMappedRoleMove)', async () => {
        W.store.tables.permissions.push({ id: 30, name: 'admin:user:update_role', description: 'Change roles', category: 'User Management' });
        W.store.tables.role_permissions.push({ role_id: ROLE.dispatcher, permission_id: 30 });
        expect(await judgeMappedRoleMove({ organizationId: ORG, targetUserId: 101, toRoleId: ROLE.hrLead, writtenBy: 121, viaSet: true, fromClient: true })).toBe('writer_cannot');
        W.store.tables.rank_mappings = [{ organization_id: ORG, discord_role_id: STAFF, rank_id: null, role_id: ROLE.hrLead, written_by: 121 }];
        guildRoles.set(101, [STAFF]);
        await adminActions['admin:sync_user_roles']({ targetUserId: 101, organizationId: ORG } as never);
        expect(roleOf(101)).toBe(ROLE.client);
    });
});

describe('setGrantsNotHeld (pure)', () => {
    it('is exact: a ladder key held above does not cover the name below it', () => {
        expect(setGrantsNotHeld(['intel:view'], ['intel:manage'])).toEqual(['intel:view']);
    });
    it('leaves a retired permission out (it gates nothing)', () => {
        expect(setGrantsNotHeld(['warrant:view'], [])).toEqual([]);
    });
    it('answers nothing for a subset', () => {
        expect(setGrantsNotHeld(['a:b', 'c:d'], ['c:d', 'a:b', 'e:f'])).toEqual([]);
    });
});
