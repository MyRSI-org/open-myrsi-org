import { describe, it, expect, vi, beforeEach } from 'vitest';

// A removed member leads and crews no open request, and a return as a Client clears any left over: a Client still on a crew
// would read that request as its responder. Each site runs leaveRequestCrewsOnDemote.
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
vi.mock('../lib/db/requests', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requests')>()),
    leaveRequestCrewsOnDemote: (await import('./fixtures/departureWorld')).effect('leaveRequestCrewsOnDemote'),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world, called } = await import('./fixtures/departureWorld');
const { deleteUser, reactivateUser } = await import('../lib/db/users');
const { getSystemRoles } = await import('../lib/db/common');

let n = 0;
let ORG = '';
const MEMBER = 111;

beforeEach(() => {
    ORG = `org-v3-return-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units ??= [];
    store.tables.user_hr_position_history ??= [];
    store.tables.member_record_events ??= [];
    store.tables.hr_onboarding_tracks ??= [];
    store.tables.member_profiles ??= [];
    store.tables.organization_bans ??= [];
    world.holders = {};
});

describe('a removal and a return as a Client leave request crews', () => {
    it('the removal leaves them, then the return as a Client leaves them again (an account removed before this fix)', async () => {
        await deleteUser(MEMBER, ORG);
        expect(user(MEMBER).deleted_at).not.toBeNull();
        expect(called('leaveRequestCrewsOnDemote')).toEqual([[ORG, MEMBER]]);
        let reactivated = true;
        try { await reactivateUser(MEMBER, { name: 'Back again' }, ORG); } catch { reactivated = false; }
        const clientRoleId = (await getSystemRoles(ORG)).client!.id;
        expect({ reactivated, role: user(MEMBER).role_id, left: called('leaveRequestCrewsOnDemote') })
            .toEqual({ reactivated: true, role: clientRoleId, left: [[ORG, MEMBER], [ORG, MEMBER]] });
    });
});
