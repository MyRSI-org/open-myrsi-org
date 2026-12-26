// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// Account deletion keeps no more than it must. Beyond the profile, the handle, the applications and the notification
// settings (tests/deleteSelf, deleteUserForgetsSettings), deleteUser now: (a) deletes every push device of the member
// (all of them, as sign-out drops this one's), fatal and before the account
//       is marked, like the rest of their notification settings: a delete that fails stops the deletion in words; (b)
//       clears their own time zone and date format, in the same write that marks the row; (c) puts the label on the name
//       stored on every message they sent to an ally: our copy "Former member N", the partner's copy of the same message
//       the bare words (another org is never given our number), found by the sender's org and member id, never by the name;
//       best-effort and logged like the rest of their Alliances work. An operation alert keeps the name it was sent under:
//       the row holds no sender id, and a name is no key (another member may share it).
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
vi.mock('../lib/db/alliances/gone', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/gone')>()),
    allianceMemberGone: (await import('./fixtures/departureWorld')).effect('allianceMemberGone'),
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
const { relabelDeletedSenderMessages } = await import('../lib/db/alliances/gone');
const { DELETED_ACCOUNT_CLEARS } = await import('../lib/peopleOps');

let n = 0;
let ORG = '';
const PARTNER = 'org-partner';
const THIRD = 'org-third';
const GONE = 111;
const STAYS = 121;
const THEIRS = 901;
const SENT_NAME = 'Kell Varo';

const t = () => world.store.tables;
const device = (id: string, userId: number): Row => ({ id, user_id: userId, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'p', auth: 'a', subscription: { endpoint: 'x' } });
/** One send, as lib/db/diplomacy.ts writes it: our copy and the partner's from one base row. */
function send(id: string, from: string, to: string, senderUserId: number, name: string): Row[] {
    const base = { conversation_id: `conv-${from}-${to}`, sender_org_id: from, sender_user_id: senderUserId, sender_display_name: name, content: 'Hello', created_at: '2026-12-01T00:00:00.000Z' };
    return [
        { ...base, id: `${id}-a`, organization_id: from, partner_org_id: to, is_read: true },
        { ...base, id: `${id}-b`, organization_id: to, partner_org_id: from, is_read: false },
    ];
}
const message = (id: string) => t().diplomatic_messages.find((r) => r.id === id) as Row;

beforeEach(() => {
    ORG = `org-erase-${++n}`;
    const store = resetWorld(ORG);
    store.tables.units ??= [];
    store.tables.user_hr_position_history ??= [];
    store.tables.member_record_events ??= [];
    store.tables.hr_onboarding_tracks ??= [];
    store.tables.member_profiles ??= [];
    store.tables.organization_bans ??= [];
    store.tables.notification_preferences = [];
    store.tables.notification_push_holds = [];
    store.tables.notification_digest_subscriptions = [];
    Object.assign(user(GONE), { timezone: 'Europe/Berlin', date_format: 'DD/MM/YYYY' });
    Object.assign(user(STAYS), { timezone: 'America/Chicago', date_format: 'MM/DD/YYYY' });
    store.tables.push_subscriptions = [device('d1', GONE), device('d2', GONE), device('d3', GONE), device('d4', STAYS)];
    store.tables.diplomatic_messages = [
        ...send('m1', ORG, PARTNER, GONE, SENT_NAME), // theirs to the partner: both copies relabelled
        ...send('m2', ORG, THIRD, GONE, SENT_NAME), // to a second partner
        ...send('m3', ORG, PARTNER, STAYS, SENT_NAME), // another member who shares the name: untouched
        ...send('m4', PARTNER, ORG, 201, 'Partner envoy'), // the partner's own message to us: untouched
    ];
    // Our copy of m2 was deleted by our org (deleteConversation deletes our side only): the partner's copy still holds the name.
    store.tables.diplomatic_messages = store.tables.diplomatic_messages.filter((r) => r.id !== 'm2-a');
    store.tables.operations = [{ id: 'op-1', organization_id: ORG }];
    store.tables.operation_alerts = [{ id: 'al-1', operation_id: 'op-1', message: 'Push now.', sender_name: SENT_NAME, created_at: '2026-12-01T00:00:00.000Z' }];
});

describe('(a) every push device of the member goes', () => {
    it('all three of theirs, none of another member\'s', async () => {
        await deleteUser(GONE, ORG);
        expect(user(GONE).deleted_at).not.toBeNull();
        expect(t().push_subscriptions.map((r) => r.id)).toEqual(['d4']);
        const del = world.store.writes().filter((c) => c.table === 'push_subscriptions');
        expect(del).toHaveLength(1);
        expect(del[0].verb).toBe('delete');
        // The bans' dropPushSubscriptions (the one delete of a member's devices): the member id alone, through requireIntId.
        expect(del[0].preds).toEqual([{ op: 'eq', col: 'user_id', val: String(GONE) }]);
    });

    it('a delete that fails stops the deletion in words, before the account is marked; a retry finishes it', async () => {
        world.store.fail = (call) => (call.table === 'push_subscriptions' && call.verb === 'delete' ? { code: '57014', message: 'canceled' } : null);
        await expect(deleteUser(GONE, ORG)).rejects.toThrow('Their notification settings could not be removed, so the account was not deleted. Try again.');
        expect(user(GONE).deleted_at ?? null).toBeNull();
        expect(user(GONE).timezone).toBe('Europe/Berlin');
        expect(t().push_subscriptions).toHaveLength(4);
        world.store.fail = () => null;
        await deleteUser(GONE, ORG);
        expect(user(GONE).deleted_at).not.toBeNull();
        expect(t().push_subscriptions.map((r) => r.id)).toEqual(['d4']);
    });
});

describe('(b) the time zone and the date format are cleared', () => {
    it('to none, in the write that marks the account; another member keeps theirs', async () => {
        await deleteUser(GONE, ORG);
        expect(user(GONE)).toMatchObject({ timezone: null, date_format: null });
        expect(user(STAYS)).toMatchObject({ timezone: 'America/Chicago', date_format: 'MM/DD/YYYY' });
        const marked = world.store.writes().find((c) => c.table === 'users' && c.verb === 'update' && (c.rows?.[0] as Row | undefined)?.deleted_at);
        expect(marked?.rows?.[0]).toMatchObject({ ...DELETED_ACCOUNT_CLEARS, timezone: null, date_format: null });
    });
});

describe('(c) the name on their messages to allies becomes the label', () => {
    it('our copy reads our label, every partner\'s copy the bare words; nobody else\'s message is touched', async () => {
        await deleteUser(GONE, ORG);
        const label = user(GONE).name as string;
        expect(label).toMatch(/^Former member [1-9]\d*$/);
        expect(message('m1-a').sender_display_name).toBe(label);
        expect(message('m1-b').sender_display_name).toBe('Former member');
        expect(message('m2-b').sender_display_name).toBe('Former member');
        // Never by name: another member with the same name keeps it, and the partner's own message is the partner's.
        for (const id of ['m3-a', 'm3-b']) expect(message(id).sender_display_name).toBe(SENT_NAME);
        for (const id of ['m4-a', 'm4-b']) expect(message(id).sender_display_name).toBe('Partner envoy');
        // Nothing else on a message changes.
        expect(message('m1-b')).toMatchObject({ content: 'Hello', organization_id: PARTNER, sender_org_id: ORG, sender_user_id: GONE, is_read: false });
    });

    it('each write names the sender by org and id, and the label alone is written', async () => {
        await deleteUser(GONE, ORG);
        const writes = world.store.writes().filter((c) => c.table === 'diplomatic_messages');
        expect(writes).toHaveLength(2);
        for (const w of writes) {
            expect(w.verb).toBe('update');
            expect(Object.keys(w.rows?.[0] as Row)).toEqual(['sender_display_name']);
            expect(w.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'sender_org_id', val: ORG }, { op: 'eq', col: 'sender_user_id', val: GONE }]));
            expect(w.preds.some((p) => p.col === 'sender_display_name')).toBe(false);
        }
        expect(writes[0].preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
        expect(writes[1].preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'partner_org_id', val: ORG }, { op: 'neq', col: 'organization_id', val: ORG }]));
    });

    it('a relabel that fails is logged and the deletion stands (best-effort, as their Alliances work)', async () => {
        world.store.fail = (call) => (call.table === 'diplomatic_messages' && call.verb === 'update' ? { code: '57014', message: 'canceled' } : null);
        await deleteUser(GONE, ORG);
        expect(user(GONE).deleted_at).not.toBeNull();
        expect(message('m1-b').sender_display_name).toBe(SENT_NAME);
    });

    it('fails closed without an org, a member or a label', async () => {
        await expect(relabelDeletedSenderMessages(undefined as unknown as string, GONE, 'Former member 1')).rejects.toThrow(/organizationId is required/);
        await expect(relabelDeletedSenderMessages(ORG, 0, 'Former member 1')).rejects.toThrow(/a member id is required/);
        await expect(relabelDeletedSenderMessages(ORG, GONE, '  ')).rejects.toThrow(/a label is required/);
        expect(world.store.writes()).toEqual([]);
    });

    it('a member our org sent nothing as: nothing is written over', async () => {
        await relabelDeletedSenderMessages(ORG, THEIRS, 'Former member 9');
        expect(t().diplomatic_messages.every((r) => r.sender_display_name !== 'Former member 9' && r.sender_display_name !== 'Former member')).toBe(true);
    });
});

describe('what deletion leaves', () => {
    it('an operation alert keeps the name it was sent under: no sender id to find it by, and a name is no key', async () => {
        await deleteUser(GONE, ORG);
        expect(world.store.writes().some((c) => c.table === 'operation_alerts')).toBe(false);
        expect(t().operation_alerts[0].sender_name).toBe(SENT_NAME);
    });
});
