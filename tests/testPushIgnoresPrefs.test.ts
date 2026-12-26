import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// Send a test always reaches the device. `user:test_push` calls notify() with `selfTest`, which skips the member's
// preferences and quiet hours and never goes to Discord: About me switched off and inside quiet hours, the test still
// pushes (and still writes its row). `selfTest` is Send a test's alone: refused, before any row, for another member, for
// two, for another type, a voice, bell only or another signal. The REAL handler, notify() and preference reader over a
// row store; the audience, the transport and Discord are stand-ins.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as Array<{ ids: number[]; payload: { title?: string; body?: string } }>,
    discord: [] as string[],
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/notificationAudience', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => to.users ?? []),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[], payload: { title?: string; body?: string }) => { h.pushes.push({ ids: [...ids], payload }); return { byUser: new Map(), unreadUserIds: [] }; }),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));
vi.mock('../lib/db/notificationRooms', () => ({
    postNoticeToRoom: vi.fn(async () => { h.discord.push('room'); return 'posted'; }),
    postAnnouncementToRoom: vi.fn(async () => { h.discord.push('announcement'); return 'posted'; }),
}));
// The handler reaches notify() through the db barrel; here the barrel is exactly the spine's file, real.
vi.mock('../lib/db', async () => {
    const spine = await import('../lib/db/notifications');
    // Here every device is on one.
    return { notify: spine.notify, SELF_TEST_TYPE: spine.SELF_TEST_TYPE, assertOwnPushDevicesOnService: async () => undefined };
});

const { notify } = await import('../lib/db/notifications');
const { userActions, TEST_ALERT_TITLE, TEST_ALERT_BODY } = await import('../api/actions/user');

const ORG = 'org-test-push';
const ME = 7;
const testPush = (userActions as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>)['user:test_push'];

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    h.discord = [];
    // About me off, push and Discord, every other kind off too, and quiet hours all day but a minute.
    h.db.rows('notification_preferences').push({
        organization_id: ORG, user_id: ME,
        push_work: false, push_about_me: false, push_ops_duty: false, push_org_business: false, push_trade: false,
        discord_work: true, discord_about_me: true, discord_ops_duty: true, discord_org_business: true, discord_trade: true,
        quiet_start: 0, quiet_end: 1439,
    });
});

describe('Send a test', () => {
    it('About me off and inside quiet hours: the test still pushes to the caller, and its row is written', async () => {
        expect(await testPush({ userId: ME, organizationId: ORG })).toEqual({ success: true });
        expect(h.pushes).toHaveLength(1);
        expect(h.pushes[0].ids).toEqual([ME]);
        expect(h.pushes[0].payload).toMatchObject({ title: TEST_ALERT_TITLE, body: TEST_ALERT_BODY });
        const rows = h.db.rows('notifications');
        expect(rows.map((r) => [r.user_id, r.type, r.category])).toEqual([[ME, 'system-test', 'about_me']]);
    });

    it('skips the choices altogether: no preference read, no hold, nothing to Discord', async () => {
        await testPush({ userId: ME, organizationId: ORG });
        expect(h.db.calls.filter((c) => c.table === 'notification_preferences')).toEqual([]);
        expect(h.db.rows('notification_push_holds')).toEqual([]);
        expect(h.discord).toEqual([]);
    });

    it('the same member, the same kind, any other notice: no push (the test is the only way past the choice)', async () => {
        await notify({ organizationId: ORG, to: { users: [ME] }, kind: 'fyi', category: 'about_me', type: 'system-test', title: 'Test alert' });
        expect(h.pushes).toEqual([]);
    });
});

describe('selfTest is Send a test alone, refused before a row is written', () => {
    const ok = { organizationId: ORG, kind: 'fyi' as const, category: 'about_me' as const, type: 'system-test', title: 'Test alert' };
    const cases: Array<[string, Record<string, unknown>]> = [
        ['for another member', { to: { users: [8] }, selfTest: { callerId: ME } }],
        ['for two members, the caller among them', { to: { users: [ME, 8] }, selfTest: { callerId: ME } }],
        ['for a permission audience', { to: { permission: 'user:manage:self' }, selfTest: { callerId: ME } }],
        ['with no caller', { to: { users: [ME] }, selfTest: {} }],
        ['for another type', { to: { users: [ME] }, type: 'finance_approval', selfTest: { callerId: ME } }],
        ['with a voice', { to: { users: [ME] }, voice: 'platform', selfTest: { callerId: ME } }],
        ['bell only', { to: { users: [ME] }, push: false, selfTest: { callerId: ME } }],
        ['with another signal', { to: { users: [ME] }, signal: 'none', selfTest: { callerId: ME } }],
        ['with an exclusion', { to: { users: [ME] }, excludeUserIds: [8], selfTest: { callerId: ME } }],
        ['with a room (Send a test never posts in a channel)', { to: { users: [ME] }, room: { group: 'finance:approve' }, selfTest: { callerId: ME } }],
    ];
    it.each(cases)('%s', async (_label, more) => {
        await expect(notify({ ...ok, ...more } as Parameters<typeof notify>[0])).rejects.toThrow(/selfTest is Send a test alone/);
        expect(h.db.rows('notifications')).toEqual([]);
        expect(h.pushes).toEqual([]);
    });
});
