import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every way a member leaves closes their Marketplace work (lib/db/marketplace/gone.ts marketplaceMemberGone)
// =============================================================================
// The call sites, the same as the Academy's and Alliances' (tests/allianceGoneWires.test.ts): the departure, the delete, a
// PERMANENT ban (a temporary one is a lockout) and every wire that moves a member to the Client ROLE ID. Each wire goes
// through it once per member actually leaving, and only then, and a failure undoes nothing. What it does is
// tests/marketplaceGone.test.ts's.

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
vi.mock('../lib/db/academy/gone', async () => ({
    academyMemberGone: (await import('./fixtures/departureWorld')).effect('academyMemberGone'),
}));
vi.mock('../lib/db/alliances/gone', async () => ({
    allianceMemberGone: (await import('./fixtures/departureWorld')).effect('allianceMemberGone'),
}));
vi.mock('../lib/db/marketplace/gone', async () => ({
    marketplaceMemberGone: (await import('./fixtures/departureWorld')).effect('marketplaceMemberGone'),
}));
vi.mock('../lib/db/government/internal', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/internal')>()),
    vacateAllPositions: (await import('./fixtures/departureWorld')).effect('vacateAllPositions'),
}));
vi.mock('../lib/db/government/notices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/notices')>()),
    releaseBillVotesOf: (await import('./fixtures/departureWorld')).effect('releaseBillVotesOf'),
}));
vi.mock('../lib/db/fleetBookings', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/fleetBookings')>()),
    cancelOwnerHullBookings: (await import('./fixtures/departureWorld')).effect('cancelOwnerHullBookings'),
}));
vi.mock('../lib/db/commsVoice', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/commsVoice')>()),
    endLeases: (await import('./fixtures/departureWorld')).effect('endLeases'),
}));
vi.mock('../lib/db/duty', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty')>()),
    endShift: (await import('./fixtures/departureWorld')).effect('endShift'),
}));
vi.mock('../lib/db/blueprints', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/blueprints')>()),
    withdrawCraftingOffers: (await import('./fixtures/departureWorld')).effect('withdrawCraftingOffers'),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: (await import('./fixtures/departureWorld')).effect('updateOrgMemberCount'),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world, called } = await import('./fixtures/departureWorld');
const { recordDeparture } = await import('../lib/db/departure');
const { deleteUser, updateUser, bulkDemoteUsersToClient } = await import('../lib/db/users');
const { createBan } = await import('../lib/db/bans');
const { getSystemRoles } = await import('../lib/db/common');

let n = 0;
let ORG = '';
const ADMIN = 133;
const MEMBER = 111;
const MEMBERS = [111, 121];

beforeEach(() => {
    ORG = `org-marketplace-gone-${++n}`;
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
const gone = () => called('marketplaceMemberGone');
const clientRole = async () => (await getSystemRoles(ORG)).client!.id;

describe('the departure', () => {
    it('closes the member\'s Marketplace work, once', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(gone()).toEqual([[ORG, MEMBER]]);
    });

    it('a close that fails does not undo the departure', async () => {
        world.failing.add('marketplaceMemberGone');
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(user(MEMBER).departed_at).not.toBeNull();
        expect(user(MEMBER).role_id).toBe(await clientRole());
    });
});

describe('the delete', () => {
    it('closes the deleted member\'s Marketplace work, once; a failure does not undo the delete', async () => {
        world.failing.add('marketplaceMemberGone');
        await deleteUser(MEMBER, ORG);
        expect(user(MEMBER).deleted_at).not.toBeNull();
        expect(gone()).toEqual([[ORG, MEMBER]]);
    });
});

describe('the org ban', () => {
    it('a permanent ban on a member closes their work; a ban on an identity alone closes nobody\'s', async () => {
        await createBan(ORG, { userId: MEMBER, discordId: null, reason: 'Conduct' }, ADMIN);
        expect(gone()).toEqual([[ORG, MEMBER]]);
        await createBan(ORG, { userId: null, discordId: '1234567890', reason: 'Conduct' }, ADMIN);
        expect(gone()).toEqual([[ORG, MEMBER]]);
    });

    it('a temporary ban is a lockout: their Marketplace work waits for them', async () => {
        await createBan(ORG, { userId: MEMBERS[1], discordId: null, reason: 'Conduct', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, ADMIN);
        expect(gone()).toEqual([]);
    });

    it('a close that fails does not undo the ban', async () => {
        world.failing.add('marketplaceMemberGone');
        const ban = await createBan(ORG, { userId: MEMBER, discordId: null, reason: 'Conduct' }, ADMIN);
        expect(ban.id).toBeDefined();
        expect(gone()).toEqual([[ORG, MEMBER]]);
    });
});

describe('a move to the Client role', () => {
    it("admin:update_user's role move closes their work; a move to another role does not", async () => {
        await updateUser(MEMBERS[0], { roleId: await clientRole() }, ORG, actor());
        expect(user(MEMBERS[0]).role_id).toBe(await clientRole());
        expect(gone()).toEqual([[ORG, MEMBERS[0]]]);
        const roles = world.store.tables.roles.filter((r) => r.organization_id === ORG);
        const other = roles.find((r) => r.id !== user(MEMBERS[1]).role_id && r.id !== user(ADMIN).role_id && r.id !== user(MEMBERS[0]).role_id && r.is_system === true);
        expect(other, 'the roles org has another system role').toBeDefined();
        await updateUser(MEMBERS[1], { roleId: other!.id as number }, ORG, actor()).catch(() => undefined);
        expect(gone()).toEqual([[ORG, MEMBERS[0]]]);
    });

    it('the bulk demote closes the work of each member it moves, once; one already a Client is skipped', async () => {
        user(MEMBERS[1]).role_id = await clientRole();
        await bulkDemoteUsersToClient(MEMBERS, ORG, actor());
        expect(gone()).toEqual([[ORG, MEMBERS[0]]]);
    });

});
