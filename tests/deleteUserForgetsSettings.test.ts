// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// deleteUser forgets the member's notification settings, the choices too (users are soft-deleted, so 040's CASCADE
// never fires): their held pushes, their digest row (the address with it) and their preferences row, in their org
// only, BEFORE the row is marked; a forget that fails stops the delete in words, so the address never outlives the
// account. Every other leaving keeps the choices (a member who comes back finds them) and forgets the holds, the
// digest row and the cached Discord DM channel.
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

const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { deleteUser } = await import('../lib/db/users');
const { recordDeparture } = await import('../lib/db/departure');
const { notificationSettingsMemberGone } = await import('../lib/db/notificationPrefs');
const { sessionsEndedBefore } = await import('../lib/endedSessions');

let n = 0;
let ORG = '';
const OTHER_ORG = 'org-elsewhere';
const ADMIN = 133;
const GONE = 111;
const STAYS = 121;

const prefs = (org: string, userId: number): Row => ({ organization_id: org, user_id: userId, push_trade: false, quiet_start: 60, quiet_end: 120, discord_dm_channel_id: '123456789012345678' });
const hold = (org: string, userId: number, notificationId: number): Row => ({ id: notificationId, organization_id: org, user_id: userId, notification_id: notificationId, held_at: '2026-10-30T01:00:00.000Z' });
const digest = (org: string, userId: number): Row => ({ organization_id: org, user_id: userId, state: 'active', email_ciphertext: 'enc:abc', email_hmac: 'h' });
const t = () => world.store.tables;
const mine = (table: string, org: string, userId: number) => (t()[table] ?? []).filter((r) => r.organization_id === org && r.user_id === userId);

beforeEach(() => {
    ORG = `org-nset-delete-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units ??= [];
    store.tables.user_hr_position_history ??= [];
    store.tables.member_record_events ??= [];
    store.tables.hr_onboarding_tracks ??= [];
    store.tables.member_profiles ??= [];
    store.tables.organization_bans ??= [];
    world.holders = {};
    store.tables.notification_preferences = [prefs(ORG, GONE), prefs(ORG, STAYS), prefs(OTHER_ORG, GONE)];
    store.tables.notification_push_holds = [hold(ORG, GONE, 1), hold(ORG, STAYS, 2), hold(OTHER_ORG, GONE, 3)];
    store.tables.notification_digest_subscriptions = [digest(ORG, GONE), digest(ORG, STAYS), digest(OTHER_ORG, GONE)];
});

describe('deleteUser forgets the settings, the choices too', () => {
    it('the member\'s holds, digest row and preferences go, in their org only', async () => {
        expect(sessionsEndedBefore(GONE)).toBeNull();
        await deleteUser(GONE, ORG);
        expect(user(GONE).deleted_at).not.toBeNull();
        // The request allowance hears that their sessions ended, with the row's own stamp (api/requestAllowance.ts).
        expect(sessionsEndedBefore(GONE)).toBe(user(GONE).tokens_valid_from);
        for (const table of ['notification_preferences', 'notification_push_holds', 'notification_digest_subscriptions']) {
            expect(mine(table, ORG, GONE), table).toEqual([]);
            expect(mine(table, ORG, STAYS), `${table}: another member's`).toHaveLength(1);
            expect(mine(table, OTHER_ORG, GONE), `${table}: the same id in another org`).toHaveLength(1);
        }
    });

    it.each(['notification_preferences', 'notification_push_holds', 'notification_digest_subscriptions'])(
        'a forget that fails on %s stops the delete in words: the account is not marked, a retry finishes it',
        async (table) => {
            world.store.fail = (call) => (call.table === table && call.verb === 'delete' ? { code: '57014', message: 'canceled' } : null);
            const heard = sessionsEndedBefore(GONE);
            await expect(deleteUser(GONE, ORG)).rejects.toThrow('Their notification settings could not be removed, so the account was not deleted. Try again.');
            expect(sessionsEndedBefore(GONE)).toBe(heard);
            expect(user(GONE).deleted_at ?? null).toBeNull();
            world.store.fail = () => null;
            await deleteUser(GONE, ORG);
            expect(user(GONE).deleted_at).not.toBeNull();
            expect(mine('notification_digest_subscriptions', ORG, GONE)).toEqual([]);
            expect(mine('notification_preferences', ORG, GONE)).toEqual([]);
        },
    );
});

describe('every other leaving keeps the choices', () => {
    it('the departure: holds and the digest row go, the cached DM channel is cleared, the choices and window stay', async () => {
        await recordDeparture(ORG, GONE, ADMIN);
        expect(mine('notification_push_holds', ORG, GONE)).toEqual([]);
        expect(mine('notification_digest_subscriptions', ORG, GONE)).toEqual([]);
        expect(mine('notification_preferences', ORG, GONE)).toEqual([expect.objectContaining({ push_trade: false, quiet_start: 60, discord_dm_channel_id: null })]);
        expect(mine('notification_preferences', ORG, STAYS)[0].discord_dm_channel_id).toBe('123456789012345678');
        expect(mine('notification_push_holds', OTHER_ORG, GONE)).toHaveLength(1);
    });

    it('fails closed without an org or a member', async () => {
        await expect(notificationSettingsMemberGone(undefined as unknown as string, GONE)).rejects.toThrow(/organizationId is required/);
        await expect(notificationSettingsMemberGone(ORG, 0)).rejects.toThrow(/a member id is required/);
        expect(mine('notification_push_holds', ORG, GONE)).toHaveLength(1);
    });

    it('one step failing still runs the others, then throws', async () => {
        world.store.fail = (call) => (call.table === 'notification_push_holds' ? { code: '57014', message: 'canceled' } : null);
        await expect(notificationSettingsMemberGone(ORG, GONE)).rejects.toThrow(/holds failed/);
        world.store.fail = () => null;
        expect(mine('notification_push_holds', ORG, GONE)).toHaveLength(1);
        expect(mine('notification_digest_subscriptions', ORG, GONE)).toEqual([]);
    });
});
