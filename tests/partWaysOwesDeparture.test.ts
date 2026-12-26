// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Part ways without personnel:record_departure owes the departure
// =============================================================================
// lib/db/departure.ts recordOrOweDeparture: with the permission the departure is recorded at once; without it nothing
// about the member changes and an owed `member_departure` action goes to the permission's holders (its whole audience
// on the signal), once per member. Its resolvers: recordDeparture (and its refusal of a departure already recorded),
// deleteUser, and a permanent ban (tests/orgBanActions.test.ts).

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
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { recordDeparture, recordOrOweDeparture } = await import('../lib/db/departure');
const { MEMBER_DEPARTURE_SOURCE, DEPARTURE_OWED_WORDS, DEPARTURE_OWED_NOT_MEMBER_WORDS } = await import('../lib/db/departureNotices');
const { deleteUser } = await import('../lib/db/users');

let n = 0;
let ORG = '';
const ADMIN = 133;
const MEMBER = 111;
const HR_MANAGER = 211;
/** An hr:manager without the departure permission (the seeded default), and an Admin with it. */
const manager = { id: HR_MANAGER, permissions: ['hr:manager', 'hr:recruiter'] };
const admin = { id: ADMIN, permissions: ['hr:manager', 'personnel:record_departure'] };

beforeEach(() => {
    ORG = `org-partways-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units = [];
    store.tables.user_hr_position_history = [];
    store.tables.member_record_events = [];
    store.tables.hr_onboarding_tracks = [];
    store.tables.member_profiles = [];
    world.holders = { 'personnel:record_departure': [ADMIN], 'hr:manager': [HR_MANAGER, ADMIN] };
});

const owed = () => openOwed(MEMBER_DEPARTURE_SOURCE, String(MEMBER));

describe('Part ways without the permission', () => {
    it("owes the departure to the permission's holders and changes nothing about the member", async () => {
        expect(await recordOrOweDeparture(ORG, MEMBER, manager)).toBe('owed');
        expect(user(MEMBER)).toMatchObject({ role_id: ROLE.member, departed_at: null });
        const ask = world.notifies.find((x) => x.source === MEMBER_DEPARTURE_SOURCE);
        expect(ask).toMatchObject({
            kind: 'action', category: 'work', sourceId: String(MEMBER), to: { permission: 'personnel:record_departure' },
            signal: 'audience', signalAudience: { permission: 'personnel:record_departure' }, title: DEPARTURE_OWED_WORDS.title,
            link: `?view=member-record&member=${MEMBER}`, push: false,
        });
        expect(owed().map((r) => r.user_id)).toEqual([ADMIN]);
    });

    it('owed once: a second Part ways while it is open writes nothing', async () => {
        await recordOrOweDeparture(ORG, MEMBER, manager);
        await recordOrOweDeparture(ORG, MEMBER, manager);
        expect(world.notifies.filter((x) => x.source === MEMBER_DEPARTURE_SOURCE)).toHaveLength(1);
    });

    it('is refused for someone already gone (404 in words), owing nothing', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        const err = await recordOrOweDeparture(ORG, MEMBER, manager).catch((e: unknown) => e);
        expect((err as Error).message).toBe(DEPARTURE_OWED_NOT_MEMBER_WORDS);
        expect(world.notifies.filter((x) => x.source === MEMBER_DEPARTURE_SOURCE)).toHaveLength(0);
    });
});

describe('Part ways with the permission', () => {
    it('records the departure at once and owes nothing', async () => {
        expect(await recordOrOweDeparture(ORG, MEMBER, admin)).toBe('recorded');
        expect(user(MEMBER)).toMatchObject({ role_id: ROLE.client, departed_by_id: ADMIN });
        expect(world.notifies.filter((x) => x.source === MEMBER_DEPARTURE_SOURCE)).toHaveLength(0);
    });
});

describe('the resolvers', () => {
    it('recording the departure resolves it, signalling the same audience', async () => {
        await recordOrOweDeparture(ORG, MEMBER, manager);
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(owed()).toEqual([]);
        expect(world.resolves.find((r) => r.source === MEMBER_DEPARTURE_SOURCE)).toMatchObject({
            sourceId: String(MEMBER), scope: 'group', resolvedBy: { by: 'user', userId: ADMIN },
            signal: 'audience', signalAudience: { permission: 'personnel:record_departure' },
        });
    });

    it('a departure already recorded answers an owed row still open (never a badge nobody can clear)', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        world.store.tables.notifications.push({ id: 999, organization_id: ORG, user_id: ADMIN, kind: 'action', source: MEMBER_DEPARTURE_SOURCE, source_id: String(MEMBER), resolved_at: null });
        await expect(recordDeparture(ORG, MEMBER, ADMIN)).rejects.toThrow();
        expect(owed()).toEqual([]);
    });

    it('deleting the account resolves it', async () => {
        await recordOrOweDeparture(ORG, MEMBER, manager);
        await deleteUser(MEMBER, ORG);
        expect(owed()).toEqual([]);
        expect(world.resolves.find((r) => r.source === MEMBER_DEPARTURE_SOURCE)).toMatchObject({ resolvedBy: { by: 'system', reason: 'member_deleted' } });
        // The deleted account's owed clearance review and owed grant are answered too.
        for (const source of ['clearance_review', 'clearance_grant']) {
            expect(world.resolves.find((r) => r.source === source)).toMatchObject({ sourceId: String(MEMBER), resolvedBy: { by: 'system', reason: 'member_deleted' } });
        }
    });
});
