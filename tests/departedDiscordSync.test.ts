// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Discord role sync never hands a departed member their access back, and never syncs a deleted account
// =============================================================================
// syncUserRoles (lib/db/users.ts) moves a Client to the role their Discord roles map to. A departed member sits on the
// Client role with `departed_at` set, so the sync left them a Member who is on neither console list; and a deleted
// account had its "Former member N" label rewritten from the Discord nickname. Behavioural: the real handlers on the
// row-store fake (tests/fixtures/departureWorld.ts), the Discord member mocked to hold the role mapped to Member.

const disc = vi.hoisted(() => ({ member: null as null | Record<string, unknown> }));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    updateOrgMemberCount: async () => undefined,
    promoteCapOf: async () => ({ limit: 100, tier: 'pro' }),
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    getDiscordMember: async () => disc.member,
    pushDiscordRolesForUser: () => Promise.resolve(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { userActions } = await import('../api/actions/user');
const { adminActions } = await import('../api/actions/admin');
const { syncAllMemberRoles } = await import('../lib/db/users');

const LEFT_AT = '2026-10-10T00:00:00.000Z';
let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-dsync-${++n}`;
    resetWorld(ORG);
    world.store.tables.rank_mappings = [{ id: 1, organization_id: ORG, discord_role_id: 'r-member', rank_id: null, role_id: ROLE.member }];
    world.store.tables.user_presence = [];
    disc.member = { roles: ['r-member'], nick: 'StillNamedInDiscord', user: { id: '1', username: 'u', global_name: 'G', avatar: null } };
    // 111 left: on the Client role with the stamp, as recordDeparture leaves them.
    Object.assign(user(111), { role_id: ROLE.client, departed_at: LEFT_AT });
});

describe('a departed member stays on Client', () => {
    it('through their own Pull my roles (user:sync_roles)', async () => {
        await userActions['user:sync_roles']({ userId: 111, organizationId: ORG } as never);
        expect(user(111)).toMatchObject({ role_id: ROLE.client, departed_at: LEFT_AT });
    });
    it('through the admin bulk sync (admin:sync_all_member_roles), while a live Client beside them is promoted', async () => {
        await syncAllMemberRoles(ORG);
        expect(user(111)).toMatchObject({ role_id: ROLE.client, departed_at: LEFT_AT });
        expect(user(101).role_id).toBe(ROLE.member);
    });
    it("through an admin's sync of the one member (admin:sync_user_roles)", async () => {
        await adminActions['admin:sync_user_roles']({ targetUserId: 111, organizationId: ORG } as never);
        expect(user(111).role_id).toBe(ROLE.client);
    });
});

describe('a deleted account is never synced', () => {
    it('admin:sync_user_roles on a deleted id is refused and the Former member label stays', async () => {
        Object.assign(user(111), { deleted_at: LEFT_AT, name: 'Former member 3', former_member_no: 3, display_name: null });
        await expect(adminActions['admin:sync_user_roles']({ targetUserId: 111, organizationId: ORG } as never)).rejects.toThrow('That is no longer available.');
        expect(user(111).name).toBe('Former member 3');
    });
});
