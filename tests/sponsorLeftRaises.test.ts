// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A sponsor who leaves raises "Assign a sponsor" (lib/db/departureNotices.ts sponsorLeftHook)
// =============================================================================
// recordDeparture of a member who sponsors an open onboarding track writes an owed `hr_sponsor_needed` action to
// hr:manager (its whole audience on the signal), one per track, once; the track keeps naming its sponsor, so it is
// never silently none. Its resolve pair: `resolveSponsorNeeded` and the track's own member leaving. Closed tracks
// and another org's are never raised.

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

const { resetWorld, user, world, openOwed } = await import('./fixtures/departureWorld');
const { recordDeparture } = await import('../lib/db/departure');
const { resolveSponsorNeeded, sponsorLeftHook, SPONSOR_NEEDED_SOURCE, SPONSOR_NEEDED_WORDS, TRACK_ENDED_WORDS } = await import('../lib/db/departureNotices');
const { bulkDemoteUsersToClient } = await import('../lib/db/users');

let n = 0;
let ORG = '';
const ADMIN = 133;
const SPONSOR = 121;
const RECRUIT = 111;
const HR_MANAGER = 211;
const track = (id: string, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: RECRUIT, sponsor_user_id: SPONSOR, verdict: null, ...over,
});

beforeEach(() => {
    ORG = `org-sponsor-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units = [];
    store.tables.user_hr_position_history = [];
    store.tables.member_record_events = [];
    store.tables.hr_onboarding_tracks = [
        track('t-open'),
        track('t-closed', { user_id: 102, verdict: 'confirm' }),
        { ...track('t-other-org', { user_id: 901 }), organization_id: `${ORG}-b` },
    ];
    world.holders = { 'hr:manager': [HR_MANAGER, ADMIN] };
});

const sponsorAsks = () => world.notifies.filter((x) => x.source === SPONSOR_NEEDED_SOURCE);

describe('the raise', () => {
    it("a departing sponsor raises one owed row per open track, to hr:manager, generic with the Onboarding link", async () => {
        await recordDeparture(ORG, SPONSOR, ADMIN);
        expect(sponsorAsks()).toHaveLength(1);
        expect(sponsorAsks()[0]).toMatchObject({
            kind: 'action', category: 'work', source: SPONSOR_NEEDED_SOURCE, sourceId: 't-open', to: { permission: 'hr:manager' },
            signal: 'audience', signalAudience: { permission: 'hr:manager' }, title: SPONSOR_NEEDED_WORDS.title,
            body: SPONSOR_NEEDED_WORDS.body, link: '?view=people-ops&page=onboarding', push: false,
        });
        expect(sponsorAsks()[0].excludeUserIds).toEqual([SPONSOR, RECRUIT]);
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open').map((r) => r.user_id).sort()).toEqual([HR_MANAGER, ADMIN].sort());
    });

    it('the track keeps naming its sponsor (never silently none)', async () => {
        await recordDeparture(ORG, SPONSOR, ADMIN);
        expect(world.store.tables.hr_onboarding_tracks.find((t) => t.id === 't-open')).toMatchObject({ sponsor_user_id: SPONSOR });
        expect(user(SPONSOR).departed_at).not.toBeNull();
    });

    it('raised once: a second hook call while the row is open writes nothing', async () => {
        await recordDeparture(ORG, SPONSOR, ADMIN);
        await sponsorLeftHook(ORG, SPONSOR, { by: 'system', reason: 'member_deleted' });
        expect(sponsorAsks()).toHaveLength(1);
    });

    it('a member who sponsors nothing raises nothing', async () => {
        await recordDeparture(ORG, 122, ADMIN);
        expect(sponsorAsks()).toHaveLength(0);
    });
});

describe('the resolve pair', () => {
    it('resolveSponsorNeeded (a sponsor assigned, the track ended) closes the row, signalling the same audience', async () => {
        await recordDeparture(ORG, SPONSOR, ADMIN);
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open')).toHaveLength(2);
        await resolveSponsorNeeded(ORG, 't-open', { by: 'user', userId: HR_MANAGER });
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open')).toEqual([]);
        expect(world.resolves.at(-1)).toMatchObject({
            source: SPONSOR_NEEDED_SOURCE, sourceId: 't-open', scope: 'group', signal: 'audience', signalAudience: { permission: 'hr:manager' },
        });
    });

    it("the track's own member leaving closes it too (their track cannot go on)", async () => {
        await recordDeparture(ORG, SPONSOR, ADMIN);
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open')).toHaveLength(2);
        await recordDeparture(ORG, RECRUIT, ADMIN);
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open')).toEqual([]);
    });
});

// The member's OWN open track ends with them (a system Part ways), so no owed row is left on a track nobody may act on
// (every onboarding writer refuses a member who left) and a rejoin's new track is not refused by the one-open index.
describe("the member's own track ends with them", () => {
    const theTrack = (id: string) => world.store.tables.hr_onboarding_tracks.find((t) => t.id === id);

    it('a departure ends it as a system Part ways, the reason said; a closed track and another org\'s are untouched', async () => {
        await recordDeparture(ORG, RECRUIT, ADMIN);
        expect(theTrack('t-open')).toMatchObject({ verdict: 'part_ways', verdict_by: null, verdict_reason: TRACK_ENDED_WORDS.left });
        expect(theTrack('t-open')?.verdict_at).toEqual(expect.any(String));
        expect(theTrack('t-closed')).toMatchObject({ verdict: 'confirm' });
        expect(theTrack('t-other-org')).toMatchObject({ verdict: null });
    });

    it('a demote to Client ends it too, and closes its "Assign a sponsor"', async () => {
        await recordDeparture(ORG, SPONSOR, ADMIN);
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open')).toHaveLength(2);
        const actor = { id: ADMIN, roleId: user(ADMIN).role_id as number, permissions: ['admin:user:update', 'admin:user:update_role'] };
        const res = await bulkDemoteUsersToClient([RECRUIT], ORG, actor);
        expect(res.updated).toBe(1);
        expect(theTrack('t-open')).toMatchObject({ verdict: 'part_ways', verdict_by: null, verdict_reason: TRACK_ENDED_WORDS.demoted });
        expect(openOwed(SPONSOR_NEEDED_SOURCE, 't-open')).toEqual([]);
    });
});
