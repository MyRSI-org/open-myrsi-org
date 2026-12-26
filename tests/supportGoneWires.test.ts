import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every way a reporter LEAVES reaches lib/db/support/gone.ts, and a move to the Client role does not. The departure, the
// delete and a permanent ban each call supportMemberGone once, and a failure there undoes nothing. What it resolves is
// tests/supportOwedResolve.test.ts's.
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
vi.mock('../lib/db/academy/gone', async () => ({ academyMemberGone: (await import('./fixtures/departureWorld')).effect('academyMemberGone') }));
vi.mock('../lib/db/alliances/gone', async () => ({ allianceMemberGone: (await import('./fixtures/departureWorld')).effect('allianceMemberGone') }));
vi.mock('../lib/db/marketplace/gone', async () => ({ marketplaceMemberGone: (await import('./fixtures/departureWorld')).effect('marketplaceMemberGone') }));
vi.mock('../lib/db/fleetGone', async () => ({ fleetMemberGone: (await import('./fixtures/departureWorld')).effect('fleetMemberGone') }));
vi.mock('../lib/db/logisticsGone', async () => ({ logisticsMemberGone: (await import('./fixtures/departureWorld')).effect('logisticsMemberGone') }));
vi.mock('../lib/db/support/gone', async () => ({ supportMemberGone: (await import('./fixtures/departureWorld')).effect('supportMemberGone') }));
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
    ORG = `org-support-gone-${++n}`;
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
const gone = () => called('supportMemberGone');
const clientRole = async () => (await getSystemRoles(ORG)).client!.id;

describe('a reporter leaving reaches Member reports', () => {
    it('the departure, once; a failure there does not undo it', async () => {
        world.failing.add('supportMemberGone');
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(gone()).toEqual([[ORG, MEMBER]]);
        expect(user(MEMBER).departed_at).not.toBeNull();
    });

    it('the delete, once; a failure there does not undo it', async () => {
        world.failing.add('supportMemberGone');
        await deleteUser(MEMBER, ORG);
        expect(gone()).toEqual([[ORG, MEMBER]]);
        expect(user(MEMBER).deleted_at).not.toBeNull();
    });

    it('a permanent ban only (a temporary one, and a ban on an identity alone, reach nothing)', async () => {
        await createBan(ORG, { userId: MEMBERS[1], discordId: null, reason: 'Conduct', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, ADMIN);
        await createBan(ORG, { userId: null, discordId: '1234567890', reason: 'Conduct' }, ADMIN);
        expect(gone()).toEqual([]);
        await createBan(ORG, { userId: MEMBER, discordId: null, reason: 'Conduct' }, ADMIN);
        expect(gone()).toEqual([[ORG, MEMBER]]);
    });

    it('a move to the Client role is not leaving: their reports stay owed', async () => {
        await updateUser(MEMBERS[0], { roleId: await clientRole() }, ORG, actor());
        await bulkDemoteUsersToClient(MEMBERS, ORG, actor());
        expect(called('logisticsMemberGone').length).toBeGreaterThan(0);
        expect(gone()).toEqual([]);
    });
});
