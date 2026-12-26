// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every way a member leaves forgets their notification settings, beside their Academy work: wherever academyMemberGone runs, notificationSettingsMemberGone runs for the same member in the same org, and
// nowhere else; and so does eventsMemberGone (v16 Events EA, lib/db/eventsGone.ts), and accessAsksMemberGone (lib/db/accessAsks.ts: their asks deleted, the reasons and words with them, their owed
// copies resolved). The wires: the departure, the delete, a PERMANENT ban (a temporary one is a lockout), and every move to the Client ROLE ID. What the forget does is
// tests/deleteUserForgetsSettings.test.ts's.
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
vi.mock('../lib/db/academy/gone', async () => ({
    academyMemberGone: (await import('./fixtures/departureWorld')).effect('academyMemberGone'),
}));
vi.mock('../lib/db/notificationPrefs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notificationPrefs')>()),
    notificationSettingsMemberGone: (await import('./fixtures/departureWorld')).effect('notificationSettingsMemberGone'),
}));
// v16 Events EA: a member gone takes their event answers with them, at every site that closes their Academy work.
vi.mock('../lib/db/eventsGone', async () => ({
    eventsMemberGone: (await import('./fixtures/departureWorld')).effect('eventsMemberGone'),
}));
// A member gone takes their access asks with them, at every site that closes their Academy work.
vi.mock('../lib/db/accessAsks', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/accessAsks')>()),
    accessAsksMemberGone: (await import('./fixtures/departureWorld')).effect('accessAsksMemberGone'),
    settleAccessAsksAfterChange: (await import('./fixtures/departureWorld')).effect('settleAccessAsksAfterChange'),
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
const MEMBERS = [111, 121];

beforeEach(() => {
    ORG = `org-nset-gone-${++n}`;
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
const clientRole = async () => (await getSystemRoles(ORG)).client!.id;
/** Each hook's calls as [org, member]: the forget at the delete carries its option as a third argument. */
const academy = () => called('academyMemberGone').map((a) => a.slice(0, 2));
const settings = () => called('notificationSettingsMemberGone').map((a) => a.slice(0, 2));
const events = () => called('eventsMemberGone').map((a) => a.slice(0, 2));
const asks = () => called('accessAsksMemberGone').map((a) => a.slice(0, 2));
const same = () => {
    expect(settings()).toEqual(academy());
    expect(events()).toEqual(academy());
    expect(asks()).toEqual(academy());
};

describe('every caller of academyMemberGone forgets the settings too', () => {
    it('the departure', async () => {
        await recordDeparture(ORG, MEMBERS[0], ADMIN);
        expect(academy()).toEqual([[ORG, MEMBERS[0]]]);
        same();
    });

    it('the delete (the forget runs with the choices, before the row is marked)', async () => {
        await deleteUser(MEMBERS[0], ORG);
        expect(academy()).toEqual([[ORG, MEMBERS[0]]]);
        same();
        expect(called('notificationSettingsMemberGone')[0][2]).toEqual({ withPreferences: true });
    });

    it('a permanent ban on a member; neither for a ban on an identity alone, nor for a temporary ban', async () => {
        await createBan(ORG, { userId: MEMBERS[0], discordId: null, reason: 'Conduct' }, ADMIN);
        await createBan(ORG, { userId: null, discordId: '1234567890', reason: 'Conduct' }, ADMIN);
        await createBan(ORG, { userId: MEMBERS[1], discordId: null, reason: 'Conduct', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, ADMIN);
        expect(academy()).toEqual([[ORG, MEMBERS[0]]]);
        same();
    });

    it("admin:update_user's move to the Client role; not a move to another role", async () => {
        await updateUser(MEMBERS[0], { roleId: await clientRole() }, ORG, actor());
        const roles = world.store.tables.roles.filter((r) => r.organization_id === ORG);
        const other = roles.find((r) => r.id !== user(MEMBERS[1]).role_id && r.id !== user(ADMIN).role_id && r.id !== user(MEMBERS[0]).role_id && r.is_system === true);
        await updateUser(MEMBERS[1], { roleId: other!.id as number }, ORG, actor()).catch(() => undefined);
        expect(academy()).toEqual([[ORG, MEMBERS[0]]]);
        same();
    });

    it("updateUser's role move settles the org's access asks at once, whichever role it moves to", async () => {
        await updateUser(MEMBERS[0], { roleId: await clientRole() }, ORG, actor());
        expect(called('settleAccessAsksAfterChange').map((a) => a[0])).toEqual([ORG]);
    });

    it('the bulk demote, each member it moves; one already a Client is skipped', async () => {
        user(MEMBERS[1]).role_id = await clientRole();
        await bulkDemoteUsersToClient(MEMBERS, ORG, actor());
        expect(academy()).toEqual([[ORG, MEMBERS[0]]]);
        same();
    });

});

describe('a forget that fails never undoes the leaving (all but the delete, whose forget is fatal by design)', () => {
    it('the departure, a ban and a move to the Client role stand', async () => {
        world.failing.add('notificationSettingsMemberGone');
        await recordDeparture(ORG, MEMBERS[0], ADMIN);
        expect(user(MEMBERS[0]).departed_at).not.toBeNull();
        const ban = await createBan(ORG, { userId: MEMBERS[1], discordId: null, reason: 'Conduct' }, ADMIN);
        expect(ban.id).toBeDefined();
        await bulkDemoteUsersToClient([ADMIN], ORG, actor()).catch(() => undefined);
        same();
    });
});
