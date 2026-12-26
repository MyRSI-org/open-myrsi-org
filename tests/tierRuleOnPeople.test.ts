// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The roles editor's tier rule, applied to PEOPLE (lib/db/users.ts assertCanChangeRoleOf)
// =============================================================================
// A member who is not on the org's system Admin ROLE ID may not change the role of anyone at or above their own tier, on every wire that moves a person's role: the record's role picker (admin:update_user), its Demote and
// the bulk demote (admin:bulk_demote_to_client), the promote (admin:promote_user), the HR hire's promote (hr:update_app_status), the departure (personnel:record_departure) and the Discord sync. Each refusal is a
// SecurityDenial and writes nothing (the sync's leaves the set). Behavioural: the real handlers against the row-store fake, seeded by tests/fixtures/departureWorld.ts (121 and 122 Dispatchers, 111 a Member, 101 a Client,
// 201 on the tier-1 custom role Recruiters, 133 an Admin). Mutation-proved: each guard's call removed, its case goes green-to-red.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: unknown) => {
        void import('./fixtures/departureWorld').then(({ world }) => world.broadcasts.push({ org, event, payload }));
        return Promise.resolve();
    },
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
    // The hire's ROLE check passes for every hirer here: this file is about the tier rule after it.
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
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { assertCanChangeRoleOf, ROLE_CHANGE_TIER_WORDS, ROLE_CHANGE_DEPARTED_WORDS, ROLE_CHANGE_DELETED_WORDS } = await import('../lib/db/users');
const { updateApplicationStatus } = await import('../lib/db/hr');
const { recordDeparture } = await import('../lib/db/departure');
const { SecurityDenial } = await import('../lib/errors');
const { ApplicationStatus } = await import('../types');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-tier-${++n}`;
    resetWorld(ORG);
});

const ROLE_PERMS = ['admin:user:update', 'admin:user:update_role'];
/** The dispatcher's acting user: its role id as stored, the permissions it would hold to reach the wire. */
const actor = (id: number) => ({ id, roleId: user(id).role_id as number, permissions: ROLE_PERMS });
const roleOf = (id: number) => user(id).role_id;

async function refusedByTier(p: Promise<unknown>): Promise<void> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecurityDenial);
    expect((err as Error).message).toBe(ROLE_CHANGE_TIER_WORDS);
}

describe('the role picker (admin:update_user with a role)', () => {
    it('a Dispatcher may not move a peer Dispatcher, and nothing is written', async () => {
        await refusedByTier(adminActions['admin:update_user']({ targetUserId: 122, roleId: ROLE.member, organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(122)).toBe(ROLE.dispatcher);
    });
    it('nor an Admin above them', async () => {
        await refusedByTier(adminActions['admin:update_user']({ targetUserId: 133, roleId: ROLE.client, organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(133)).toBe(ROLE.admin);
    });
    it('but may move a Member below them', async () => {
        await adminActions['admin:update_user']({ targetUserId: 111, roleId: ROLE.client, organizationId: ORG, user: actor(121) } as never);
        expect(roleOf(111)).toBe(ROLE.client);
    });
});

describe("the record's Demote and the bulk demote (admin:bulk_demote_to_client)", () => {
    it('Demote (one id) refuses a peer', async () => {
        await refusedByTier(adminActions['admin:bulk_demote_to_client']({ targetUserIds: [122], organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(122)).toBe(ROLE.dispatcher);
    });
    it('a bulk list with one peer in it is refused whole, before anything is written', async () => {
        await refusedByTier(adminActions['admin:bulk_demote_to_client']({ targetUserIds: [111, 122], organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(111)).toBe(ROLE.member);
        expect(roleOf(122)).toBe(ROLE.dispatcher);
    });
    it('a list of members below the actor is demoted', async () => {
        const res = await adminActions['admin:bulk_demote_to_client']({ targetUserIds: [111], organizationId: ORG, user: actor(121) } as never);
        expect(res).toMatchObject({ updated: 1 });
        expect(roleOf(111)).toBe(ROLE.client);
    });
});

describe('the bulk promote (admin:bulk_promote_users)', () => {
    it('a batch with a peer in it is refused whole, before anything is written', async () => {
        await refusedByTier(adminActions['admin:bulk_promote_users']({ targetUserIds: [101, 122], organizationId: ORG, user: actor(121) } as never));
        expect(roleOf(101)).toBe(ROLE.client);
        expect(roleOf(122)).toBe(ROLE.dispatcher);
    });
    it('a Client may not promote a Client, though the actor object says Member (the stored role is judged)', async () => {
        await refusedByTier(adminActions['admin:bulk_promote_users']({
            targetUserIds: [102], organizationId: ORG, user: { id: 101, roleId: ROLE.member, permissions: ROLE_PERMS },
        } as never));
        expect(roleOf(102)).toBe(ROLE.client);
    });
    it('but a Dispatcher promotes Clients below them', async () => {
        const res = await adminActions['admin:bulk_promote_users']({ targetUserIds: [101, 102], organizationId: ORG, user: actor(121) } as never);
        expect(res).toMatchObject({ updated: 2 });
        expect([roleOf(101), roleOf(102)]).toEqual([ROLE.member, ROLE.member]);
    });
});

describe('the promote (admin:promote_user)', () => {
    it('a member on a tier-1 role may not promote a Client, their peer', async () => {
        await refusedByTier(adminActions['admin:promote_user']({ targetUserId: 101, organizationId: ORG, user: actor(201) } as never));
        expect(roleOf(101)).toBe(ROLE.client);
    });
});

describe("the HR hire's promote (hr:update_app_status, Hired)", () => {
    it('a hirer on a tier-1 role may not make a Client a Member: refused before the status is written', async () => {
        W.store.tables.hr_applications = [{ id: 'app-1', organization_id: ORG, linked_user_id: 101, status: ApplicationStatus.Interviewing }];
        await refusedByTier(updateApplicationStatus('app-1', ApplicationStatus.Hired, 'welcome', 201, ORG));
        expect(W.store.tables.hr_applications[0].status).toBe(ApplicationStatus.Interviewing);
        expect(roleOf(101)).toBe(ROLE.client);
    });
});

describe('the departure (personnel:record_departure)', () => {
    it('a Dispatcher may not record a peer leaving', async () => {
        await refusedByTier(recordDeparture(ORG, 122, 121));
        expect(user(122)).toMatchObject({ role_id: ROLE.dispatcher, departed_at: null });
    });
});

describe('a departed member or a deleted account moves only to Client, the system Admin included', () => {
    const departed = (id: number) => Object.assign(user(id), { departed_at: '2026-10-10T00:00:00.000Z' });
    async function refusedWith(p: Promise<unknown>, words: string): Promise<void> {
        const err = await p.then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe(words);
    }
    it('the role picker', async () => {
        departed(101);
        await refusedWith(adminActions['admin:update_user']({ targetUserId: 101, roleId: ROLE.member, organizationId: ORG, user: actor(133) } as never), ROLE_CHANGE_DEPARTED_WORDS);
        expect(roleOf(101)).toBe(ROLE.client);
    });
    it('the promote', async () => {
        departed(101);
        await refusedWith(adminActions['admin:promote_user']({ targetUserId: 101, organizationId: ORG, user: actor(133) } as never), ROLE_CHANGE_DEPARTED_WORDS);
        expect(roleOf(101)).toBe(ROLE.client);
    });
    it('the bulk promote, whole', async () => {
        departed(101);
        await refusedWith(adminActions['admin:bulk_promote_users']({ targetUserIds: [102, 101], organizationId: ORG, user: actor(133) } as never), ROLE_CHANGE_DEPARTED_WORDS);
        expect([roleOf(101), roleOf(102)]).toEqual([ROLE.client, ROLE.client]);
    });
    // The hire is the ONE way back for a departed member (re-recruitment clears the stamp, lib/db/hirePromote.ts); a deleted
    // account's hire is still refused before the status is written. tests/hireRoleRule.test.ts runs the v16 accept.
    it("the hire's promote: a departed member is hired again (the stamp cleared); a deleted account is refused, nothing written", async () => {
        departed(101);
        W.store.tables.hr_applications = [{ id: 'app-1', organization_id: ORG, linked_user_id: 101, status: ApplicationStatus.Interviewing }];
        await updateApplicationStatus('app-1', ApplicationStatus.Hired, 'welcome', 133, ORG);
        expect(W.store.tables.hr_applications[0].status).toBe(ApplicationStatus.Hired);
        expect(user(101)).toMatchObject({ role_id: ROLE.member, departed_at: null });
        Object.assign(user(102), { deleted_at: '2026-10-10T00:00:00.000Z' });
        W.store.tables.hr_applications = [{ id: 'app-2', organization_id: ORG, linked_user_id: 102, status: ApplicationStatus.Interviewing }];
        await refusedWith(updateApplicationStatus('app-2', ApplicationStatus.Hired, 'welcome', 133, ORG), ROLE_CHANGE_DELETED_WORDS);
        expect(W.store.tables.hr_applications[0].status).toBe(ApplicationStatus.Interviewing);
        expect(roleOf(102)).toBe(ROLE.client);
    });
    it('a deleted account', async () => {
        Object.assign(user(102), { deleted_at: '2026-10-10T00:00:00.000Z' });
        await refusedWith(adminActions['admin:update_user']({ targetUserId: 102, roleId: ROLE.member, organizationId: ORG, user: actor(133) } as never), ROLE_CHANGE_DELETED_WORDS);
        expect(roleOf(102)).toBe(ROLE.client);
    });
    it('a departed member found off Client is still demoted back to it', async () => {
        departed(111);
        const res = await adminActions['admin:bulk_demote_to_client']({ targetUserIds: [111], organizationId: ORG, user: actor(133) } as never);
        expect(res).toMatchObject({ updated: 1 });
        expect(roleOf(111)).toBe(ROLE.client);
    });
});

describe('the Discord sync (syncUserRoles), judged as the act of the mapping\'s writer', () => {
    const STAFF = '444444444444444444';
    const mapToDispatcher = (writtenBy: number) => {
        W.store.tables.permissions.push({ id: 30, name: 'admin:user:update_role', description: 'Change roles', category: 'User Management' });
        W.store.tables.role_permissions.push({ role_id: ROLE.dispatcher, permission_id: 30 });
        W.store.tables.rank_mappings = [{ organization_id: ORG, discord_role_id: STAFF, rank_id: null, role_id: ROLE.dispatcher, written_by: writtenBy }];
    };
    beforeEach(() => guildRoles.clear());
    it("a Dispatcher's mapping does not move a member on a custom set at the Dispatcher's tier (the sync reads it as Member-tier)", async () => {
        mapToDispatcher(121);
        W.store.tables.role_permissions.push({ role_id: ROLE.hrLead, permission_id: 10 }); // request:dispatch: tier 3
        guildRoles.set(211, [STAFF]);
        await adminActions['admin:sync_user_roles']({ targetUserId: 211, organizationId: ORG } as never);
        expect(roleOf(211)).toBe(ROLE.hrLead);
    });
    it('nor its writer', async () => {
        mapToDispatcher(121);
        W.store.tables.users.find((u) => u.id === 121)!.role_id = ROLE.recruiters;
        W.store.tables.role_permissions.push({ role_id: ROLE.recruiters, permission_id: 30 }, { role_id: ROLE.recruiters, permission_id: 1 });
        guildRoles.set(121, [STAFF]);
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.recruiters);
    });
    it('but moves a member below them', async () => {
        mapToDispatcher(121);
        guildRoles.set(111, [STAFF]);
        await adminActions['admin:sync_user_roles']({ targetUserId: 111, organizationId: ORG } as never);
        expect(roleOf(111)).toBe(ROLE.dispatcher);
    });
});

describe('the guard itself', () => {
    it("passes the system Admin by role id on anyone, an Admin included", async () => {
        await expect(assertCanChangeRoleOf({ id: 133 }, [121, 131, 111], ORG)).resolves.toBeInstanceOf(Map);
    });
    it('reads the actor from the database, not the object it was handed', async () => {
        // 121 claims to be on the Admin role; the stored Dispatcher role is what is judged.
        await refusedByTier(assertCanChangeRoleOf({ id: 121, roleId: ROLE.admin } as never, 122, ORG));
    });
    it('a member outside the org is a SecurityDenial', async () => {
        await expect(assertCanChangeRoleOf({ id: 133 }, 901, ORG)).rejects.toBeInstanceOf(SecurityDenial);
    });
    it('a target already on the role it would get moves nowhere and is not judged', async () => {
        const judged = await assertCanChangeRoleOf({ id: 121 }, [122], ORG, { toRoleId: ROLE.dispatcher });
        expect(judged.size).toBe(0);
    });
});

