import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every wire that moves a member to the Client role leaves their crew. The crew leave itself (leaveCrewOnDemote;
// duty_leave_crew, the shift kept) is tests/crewLifecycle.test.ts's, so here it is the owning site's spy and this file
// proves each wire goes through it, once per member actually moved, and only on a move to the Client role.
// =============================================================================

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
vi.mock('../lib/db/dutyCrews', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/dutyCrews')>()),
    leaveCrewOnDemote: (await import('./fixtures/departureWorld')).effect('leaveCrewOnDemote'),
}));
// The request crews' leave (lib/db/requests.ts leaveRequestCrewsOnDemote, run for real in tests/requestAsk.test.ts): each wire
// loads it on use, so the owning module's spy is what this file reads.
vi.mock('../lib/db/requests', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requests')>()),
    leaveRequestCrewsOnDemote: (await import('./fixtures/departureWorld')).effect('leaveRequestCrewsOnDemote'),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: (await import('./fixtures/departureWorld')).effect('updateOrgMemberCount'),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world, called } = await import('./fixtures/departureWorld');
const { bulkDemoteUsersToClient, updateUser } = await import('../lib/db/users');
const { getSystemRoles } = await import('../lib/db/common');

let n = 0;
let ORG = '';
const ADMIN = 133;
const MEMBERS = [111, 121];

beforeEach(() => {
    ORG = `org-crew-demote-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units ??= [];
    store.tables.user_hr_position_history ??= [];
    store.tables.member_record_events ??= [];
    store.tables.hr_onboarding_tracks ??= [];
    world.holders = {};
});

const actor = () => ({ id: ADMIN, roleId: user(ADMIN).role_id as number, permissions: ['admin:user:update', 'admin:user:update_role'] });

describe('the bulk demote', () => {
    it('each member moved to the Client role leaves their crew, once, through the owning site', async () => {
        const res = await bulkDemoteUsersToClient(MEMBERS, ORG, actor());
        expect(res.updated).toBe(MEMBERS.length);
        expect(called('leaveCrewOnDemote')).toEqual(MEMBERS.map((id) => [ORG, id]));
        // And the leads and crews of the org's open requests, once a member.
        expect(called('leaveRequestCrewsOnDemote')).toEqual(MEMBERS.map((id) => [ORG, id]));
    });

    it('a member already on the Client role is skipped and leaves nothing', async () => {
        const clientRoleId = (await getSystemRoles(ORG)).client!.id;
        user(MEMBERS[0]).role_id = clientRoleId;
        await bulkDemoteUsersToClient([MEMBERS[0]], ORG, actor());
        expect(called('leaveCrewOnDemote')).toEqual([]);
        expect(called('leaveRequestCrewsOnDemote')).toEqual([]);
    });
});


describe("admin:update_user's role move", () => {
    it('a move to the Client role leaves the crew', async () => {
        const clientRoleId = (await getSystemRoles(ORG)).client!.id;
        await updateUser(MEMBERS[0], { roleId: clientRoleId }, ORG, actor());
        expect(user(MEMBERS[0]).role_id).toBe(clientRoleId);
        expect(called('leaveCrewOnDemote')).toEqual([[ORG, MEMBERS[0]]]);
        expect(called('leaveRequestCrewsOnDemote')).toEqual([[ORG, MEMBERS[0]]]);
    });

    it('a move to any other role leaves nothing', async () => {
        const roles = world.store.tables.roles.filter((r) => r.organization_id === ORG);
        const clientRoleId = (await getSystemRoles(ORG)).client!.id;
        const other = roles.find((r) => r.id !== clientRoleId && r.id !== user(MEMBERS[0]).role_id && r.id !== user(ADMIN).role_id && r.is_system === true);
        expect(other, 'the roles org has a second non-Client role').toBeDefined();
        await updateUser(MEMBERS[0], { roleId: other!.id as number }, ORG, actor()).catch(() => undefined);
        expect(called('leaveCrewOnDemote')).toEqual([]);
        expect(called('leaveRequestCrewsOnDemote')).toEqual([]);
    });
});
