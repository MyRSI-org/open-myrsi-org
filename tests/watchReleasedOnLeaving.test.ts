import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every way a member leaves releases their watches (releaseWatchesOf 'left' for every slot not ended). Each wire
// goes through it once per member actually leaving, and only then. What the release itself does (every held slot
// not ended opened, the gaps owed, never throws) is tests/dutyGapResolvePairs.test.ts's.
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
vi.mock('../lib/db/dutyWatches', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/dutyWatches')>()),
        releaseWatchesOf: w.effect('releaseWatchesOf'),
        releaseWatchesOnLeaving: w.effect('releaseWatchesOnLeaving'),
    };
});
vi.mock('../lib/db/dutyCrews', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/dutyCrews')>()),
    leaveCrewOnDemote: (await import('./fixtures/departureWorld')).effect('leaveCrewOnDemote'),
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
    ORG = `org-watch-leave-${++n}`;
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
const released = () => called('releaseWatchesOnLeaving');
const clientRole = async () => (await getSystemRoles(ORG)).client!.id;

describe('the departure', () => {
    it("releases every slot of the member's not ended, as leaving", async () => {
        const before = Date.now();
        await recordDeparture(ORG, MEMBER, ADMIN);
        const calls = called('releaseWatchesOf');
        expect(calls).toHaveLength(1);
        const [org, member, from, to, reason] = calls[0];
        expect([org, member, to, reason]).toEqual([ORG, MEMBER, null, 'left']);
        expect(from as number).toBeGreaterThanOrEqual(before);
        expect(from as number).toBeLessThanOrEqual(Date.now());
    });

    it('a release that fails does not undo the departure', async () => {
        world.failing.add('releaseWatchesOf');
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(user(MEMBER).departed_at).not.toBeNull();
        expect(user(MEMBER).role_id).toBe(await clientRole());
    });
});

describe('the delete', () => {
    it('releases the deleted member, once', async () => {
        await deleteUser(MEMBER, ORG);
        expect(user(MEMBER).deleted_at).not.toBeNull();
        expect(released()).toEqual([[ORG, MEMBER]]);
    });
});

describe('the org ban', () => {
    it('a ban on a member releases them; a ban on an identity alone releases nobody', async () => {
        await createBan(ORG, { userId: MEMBER, discordId: null, reason: 'Conduct' }, ADMIN);
        expect(released()).toEqual([[ORG, MEMBER]]);
        await createBan(ORG, { userId: null, discordId: '1234567890', reason: 'Conduct' }, ADMIN);
        expect(released()).toEqual([[ORG, MEMBER]]);
    });

    it('a temporary ban releases them too (a lockout cannot go on duty)', async () => {
        await createBan(ORG, { userId: MEMBERS[1], discordId: null, reason: 'Conduct', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, ADMIN);
        expect(released()).toEqual([[ORG, MEMBERS[1]]]);
    });
});

describe('a move to the Client role', () => {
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
