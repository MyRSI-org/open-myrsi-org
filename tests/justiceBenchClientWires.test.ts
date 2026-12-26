import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every wire that moves a member to the system Client ROLE ID releases their benches
// =============================================================================
// What it does is tests/justiceBenchOnClient.test.ts's.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/common')>()),
        broadcastToOrg: (org: unknown, event: string, payload: unknown) => { w.world.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
    };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/government/justice/lifecycle', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/justice/lifecycle')>()),
    onMemberMadeClient: (await import('./fixtures/departureWorld')).effect('onMemberMadeClient'),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: (await import('./fixtures/departureWorld')).effect('updateOrgMemberCount'),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world, called } = await import('./fixtures/departureWorld');
const { updateUser, bulkDemoteUsersToClient } = await import('../lib/db/users');
const { getSystemRoles } = await import('../lib/db/common');

let n = 0;
let ORG = '';
const ADMIN = 133;
const MEMBERS = [111, 121];

beforeEach(() => {
    ORG = `org-bench-client-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units ??= [];
    store.tables.user_hr_position_history ??= [];
    store.tables.member_record_events ??= [];
    store.tables.hr_onboarding_tracks ??= [];
    store.tables.member_profiles ??= [];
    store.tables.organization_bans ??= [];
    world.holders = {};
});

const actor = () => ({ id: ADMIN, roleId: user(ADMIN).role_id as number, permissions: ['admin:user:update', 'admin:user:update_role'] });
const released = () => called('onMemberMadeClient');
const clientRole = async () => (await getSystemRoles(ORG)).client!.id;

describe('a move to the Client role releases the benches', () => {
    it("admin:update_user's role move releases them; a move to another role does not", async () => {
        await updateUser(MEMBERS[0], { roleId: await clientRole() }, ORG, actor());
        expect(user(MEMBERS[0]).role_id).toBe(await clientRole());
        expect(released()).toEqual([[ORG, MEMBERS[0]]]);
        const roles = world.store.tables.roles.filter((r) => r.organization_id === ORG);
        const other = roles.find((r) => r.id !== user(MEMBERS[1]).role_id && r.id !== user(ADMIN).role_id && r.id !== user(MEMBERS[0]).role_id && r.is_system === true);
        expect(other, 'the roles org has another system role').toBeDefined();
        await updateUser(MEMBERS[1], { roleId: other!.id as number }, ORG, actor()).catch(() => undefined);
        expect(released()).toEqual([[ORG, MEMBERS[0]]]);
    });

    it('the bulk demote releases each member it moves, once; one already a Client is skipped', async () => {
        user(MEMBERS[1]).role_id = await clientRole();
        await bulkDemoteUsersToClient(MEMBERS, ORG, actor());
        expect(released()).toEqual([[ORG, MEMBERS[0]]]);
    });

});
