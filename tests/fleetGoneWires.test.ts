import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every way a member leaves reaches Fleet where it reaches the Marketplace (lib/db/fleetGone.ts fleetMemberGone). The
// parity is behavioural; on every wire fleetMemberGone is called exactly when, and as often as, marketplaceMemberGone, and
// a Fleet close that fails undoes nothing. What fleetMemberGone does is tests/fleetLoanNoticePairs.test.ts's.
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
    ORG = `org-fleet-gone-${++n}`;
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
const fleet = () => called('fleetMemberGone');
const market = () => called('marketplaceMemberGone');
const clientRole = async () => (await getSystemRoles(ORG)).client!.id;
/** Fleet is reached exactly where the Marketplace is, and at least once. */
const inParity = (expected: unknown[][]) => { expect(market()).toEqual(expected); expect(fleet()).toEqual(market()); };

describe('every wire that reaches the Marketplace reaches Fleet', () => {
    it('the departure; a Fleet close that fails does not undo it', async () => {
        world.failing.add('fleetMemberGone');
        await recordDeparture(ORG, MEMBER, ADMIN);
        inParity([[ORG, MEMBER]]);
        expect(user(MEMBER).departed_at).not.toBeNull();
    });

    it('the delete; a failure does not undo it', async () => {
        world.failing.add('fleetMemberGone');
        await deleteUser(MEMBER, ORG);
        inParity([[ORG, MEMBER]]);
        expect(user(MEMBER).deleted_at).not.toBeNull();
    });

    it('a permanent ban (a temporary one, and a ban on an identity alone, reach neither)', async () => {
        await createBan(ORG, { userId: MEMBERS[1], discordId: null, reason: 'Conduct', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, ADMIN);
        await createBan(ORG, { userId: null, discordId: '1234567890', reason: 'Conduct' }, ADMIN);
        inParity([]);
        world.failing.add('fleetMemberGone');
        await createBan(ORG, { userId: MEMBER, discordId: null, reason: 'Conduct' }, ADMIN);
        inParity([[ORG, MEMBER]]);
    });

    it("admin:update_user's move to the Client role, and the bulk demote (one already a Client skipped)", async () => {
        await updateUser(MEMBERS[0], { roleId: await clientRole() }, ORG, actor());
        inParity([[ORG, MEMBERS[0]]]);
        await bulkDemoteUsersToClient(MEMBERS, ORG, actor());
        inParity([[ORG, MEMBERS[0]], [ORG, MEMBERS[1]]]);
    });

});
