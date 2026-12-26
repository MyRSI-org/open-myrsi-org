import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// Who gets a private message. The REAL notify(), its preference read, lib/db/notificationDm.ts and
// lib/db/notificationRooms.ts over a row store; the audience, the push transport and the Discord sender are stand-ins. A
// message goes only to a member whose kind has Discord on (a stored switch: the default is off everywhere) and who has a
// Discord id; never for a bell-only notice, the emergency message or any voice, a notice on a quiet signal or Send a test;
// never held by quiet hours; a failed preference read sends none.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    pushes: [] as number[][],
    sent: [] as Array<{ org: string; discordId: string; cached: string | null; content: string }>,
    batches: [] as Array<Promise<unknown>>,
    zone: 'UTC',
    platformBans: new Set<string>(),
    platformDown: false,
}));
vi.mock('../lib/db/platformBanList.js', () => ({
    platformBanned: async (id: string | null | undefined) => {
        if (h.platformDown) throw new Error('could not tell');
        return !!id && h.platformBans.has(id);
    },
    forgetPlatformBans: () => undefined,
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
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => to.users ?? []),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async (ids: readonly number[]) => { h.pushes.push([...ids]); return { byUser: new Map(), unreadUserIds: [] }; }),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: h.zone, dateFormat: null }]))),
}));
vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: vi.fn(async () => 'bot-token') }));
vi.mock('../lib/discord', () => ({
    enqueueChannelPost: vi.fn(async (_c: string, fn: () => Promise<unknown>) => fn()),
    sendDiscordChannelMessage: vi.fn(async () => ({ messageId: '1' })),
    sendDiscordDirectMessage: vi.fn(async (org: string, discordId: string, cached: string | null, payload: { content: string }) => {
        h.sent.push({ org, discordId, cached, content: payload.content });
        return { outcome: 'sent', channelId: cached ?? '900000000000000001' };
    }),
}));
vi.mock('../lib/db/notificationDm', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/notificationDm')>();
    return {
        ...actual,
        messageMembersByDiscord: vi.fn((...args: Parameters<typeof actual.messageMembersByDiscord>) => {
            const run = actual.messageMembersByDiscord(...args);
            h.batches.push(run);
            return run;
        }),
    };
});

const { notify, SELF_TEST_TYPE } = await import('../lib/db/notifications');
// Warm the module notify() imports lazily: cold, under coverage on a loaded box, the import outlasts settle() and its message lands in the next test.
await import('../lib/db/notificationDm');

const ORG = 'org-dm';
const OTHER_ORG = 'org-dm-other';
const discordIdOf = (userId: number): string => `10000000000000000${userId}`;
let seq = 0;

const member = (userId: number, more: Record<string, unknown> = {}) =>
    h.db.rows('users').push({ id: userId, organization_id: ORG, discord_id: discordIdOf(userId), deleted_at: null, ...more });
const pref = (userId: number, more: Record<string, unknown>, org = ORG) => h.db.rows('notification_preferences').push({
    organization_id: org, user_id: userId, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null,
    discord_work: null, discord_about_me: null, discord_ops_duty: null, discord_org_business: null, discord_trade: null,
    quiet_start: null, quiet_end: null, discord_dm_channel_id: null, discord_failed_at: null, ...more,
});
type Kind = 'work' | 'trade' | 'org_business' | 'ops_duty' | 'about_me';
const tell = (category: Kind, users: number[], more: Record<string, unknown> = {}) => notify({
    organizationId: ORG, to: { users }, kind: 'fyi', category, type: `dm_notice_${++seq}`, title: 'Something is waiting', link: 'finances', ...more,
} as Parameters<typeof notify>[0]);

/** Let the deferred hand-off run, then wait for every batch it started. */
async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 0));
    await vi.dynamicImportSettled();
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(h.batches);
}
const sentTo = () => h.sent.map((s) => s.discordId);

beforeEach(() => {
    h.db.reset();
    h.pushes = [];
    h.sent = [];
    h.batches = [];
    h.zone = 'UTC';
    h.platformBans.clear();
    h.platformDown = false;
    h.db.rows('settings').push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'enc:stored' } });
    h.db.rows('organizations').push({ id: ORG, slug: 'alpha' });
    for (const id of [1, 2, 3, 4]) member(id);
});

describe('only the kinds a member switched on', () => {
    it('Work on for one member: only they get a message; off, and no row (the default, off), get none', async () => {
        pref(1, { discord_work: true });
        pref(2, { discord_work: false });
        pref(4, { discord_trade: true });
        await tell('work', [1, 2, 3, 4]);
        await settle();
        expect(sentTo()).toEqual([discordIdOf(1)]);
        expect(h.sent[0].org).toBe(ORG);
    });

    it('a switch left at its default sends nothing, for every kind', async () => {
        for (const id of [1, 2, 3, 4]) pref(id, {});
        for (const kind of ['work', 'about_me', 'ops_duty', 'org_business', 'trade'] as const) await tell(kind, [1, 2, 3, 4]);
        await settle();
        expect(h.sent).toEqual([]);
    });

    it('another kind switched on is not this one', async () => {
        pref(1, { discord_trade: true, discord_work: false });
        await tell('work', [1]);
        await tell('trade', [1]);
        await settle();
        expect(h.sent).toHaveLength(1);
    });

    it("Discord stands apart from the push: push off and Discord on still messages; the push still goes to the other", async () => {
        pref(1, { push_work: false, discord_work: true });
        await tell('work', [1, 2]);
        await settle();
        expect(h.pushes).toEqual([[2]]);
        expect(sentTo()).toEqual([discordIdOf(1)]);
    });

    it("another org's row for the same member id is not their choice here", async () => {
        pref(1, { discord_work: true }, OTHER_ORG);
        await tell('work', [1]);
        await settle();
        expect(h.sent).toEqual([]);
    });
});

describe('never these notices', () => {
    beforeEach(() => {
        for (const id of [1, 2]) pref(id, { discord_work: true, discord_about_me: true, discord_org_business: true });
    });

    it('bell only (push: false): rows written, no message, the hand-off never called', async () => {
        await tell('work', [1, 2], { push: false });
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(2);
        expect(h.batches).toEqual([]);
        expect(h.sent).toEqual([]);
    });

    it('the emergency message: no message', async () => {
        await notify({ organizationId: ORG, to: { users: [1, 2] }, kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', sourceId: 'thread-1', type: 'eam', title: 'Emergency' });
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(2);
        expect(h.batches).toEqual([]);
        expect(h.sent).toEqual([]);
    });

    it('any other voice (platform, build): no message', async () => {
        await tell('about_me', [1, 2], { voice: 'platform' });
        await tell('org_business', [1, 2], { voice: 'build' });
        await settle();
        expect(h.db.rows('notifications')).toHaveLength(4);
        expect(h.batches).toEqual([]);
        expect(h.sent).toEqual([]);
    });

    it.each([
        ['audience', { signal: 'audience', signalAudience: { users: [1, 2, 3] } }],
        ['none', { signal: 'none' }],
    ])('a quiet signal (%s): the push follows the choices, no message (Discord would learn who is cleared)', async (_label, more) => {
        await tell('work', [1, 2], more);
        await settle();
        expect(h.pushes).toEqual([[1, 2]]);
        expect(h.batches).toEqual([]);
        expect(h.sent).toEqual([]);
    });

    it('Send a test: pushed, no message', async () => {
        await notify({ organizationId: ORG, to: { users: [1] }, kind: 'fyi', category: 'about_me', type: SELF_TEST_TYPE, title: 'Test alert', selfTest: { callerId: 1 } });
        await settle();
        expect(h.pushes).toEqual([[1]]);
        expect(h.batches).toEqual([]);
        expect(h.sent).toEqual([]);
    });
});

describe('never held by quiet hours', () => {
    it('inside the window: the push is held, the message goes now', async () => {
        const now = new Date();
        const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
        pref(1, { discord_work: true, quiet_start: (minute + 1380) % 1440, quiet_end: (minute + 60) % 1440 });
        await tell('work', [1]);
        await settle();
        expect(h.pushes).toEqual([]);
        expect(h.db.rows('notification_push_holds')).toHaveLength(1);
        expect(sentTo()).toEqual([discordIdOf(1)]);
    });
});

describe('who cannot be messaged', () => {
    it('no Discord id (none, or not one): no message', async () => {
        h.db.rows('users').find((u) => u.id === 2)!.discord_id = null;
        h.db.rows('users').find((u) => u.id === 3)!.discord_id = 'not-a-snowflake';
        for (const id of [1, 2, 3]) pref(id, { discord_work: true });
        await tell('work', [1, 2, 3]);
        await settle();
        expect(sentTo()).toEqual([discordIdOf(1)]);
    });

    it('a member gone (deleted) is not messaged', async () => {
        h.db.rows('users').find((u) => u.id === 2)!.deleted_at = '2026-10-01T00:00:00Z';
        for (const id of [1, 2]) pref(id, { discord_work: true });
        await tell('work', [1, 2]);
        await settle();
        expect(sentTo()).toEqual([discordIdOf(1)]);
    });

    it('a member under an active ban (for good, or for a time not yet over) is not messaged; a ban lifted or expired is no bar', async () => {
        for (const id of [1, 2, 3, 4]) pref(id, { discord_work: true });
        const ban = (userId: number, more: Record<string, unknown>) => h.db.rows('organization_bans').push({
            id: userId, organization_id: ORG, user_id: userId, discord_id: discordIdOf(userId), expires_at: null, lifted_at: null, ...more,
        });
        ban(1, { lifted_at: '2026-10-01T00:00:00Z' });
        ban(2, {});
        ban(3, { expires_at: new Date(Date.now() + 86_400_000).toISOString() });
        ban(4, { expires_at: new Date(Date.now() - 60_000).toISOString() });
        await tell('work', [1, 2, 3, 4]);
        await settle();
        expect(sentTo().sort()).toEqual([discordIdOf(1), discordIdOf(4)]);
        const [summary] = await Promise.all(h.batches) as Array<{ banned: number }>;
        expect(summary.banned).toBe(2);
    });

    it('an account the platform bans is not messaged, and while that cannot be told nobody is', async () => {
        for (const id of [1, 2]) pref(id, { discord_work: true });
        h.platformBans.add(discordIdOf(1));
        await tell('work', [1, 2]);
        await settle();
        expect(sentTo()).toEqual([discordIdOf(2)]);
        h.sent = [];
        h.platformDown = true;
        await tell('work', [1, 2]);
        await settle();
        expect(sentTo()).toEqual([]);
    });

    it('the ban read fails: no message to anyone (quieter, never louder)', async () => {
        for (const id of [1, 2]) pref(id, { discord_work: true });
        h.db.failNext.push({ table: 'organization_bans', verb: 'select', error: { code: '57014', message: 'canceled' } });
        await tell('work', [1, 2]);
        await settle();
        expect(h.sent).toEqual([]);
        const summaries = await Promise.all(h.batches) as Array<{ stopped?: string }>;
        expect(summaries.map((s) => s.stopped)).toEqual(['read_failed']);
    });

    it('the preference read fails: no push and no message (quieter, never louder)', async () => {
        pref(1, { discord_work: true });
        h.db.failNext.push({ table: 'notification_preferences', verb: 'select', error: { code: '57014', message: 'canceled' } });
        await tell('work', [1]);
        await settle();
        expect(h.pushes).toEqual([]);
        expect(h.batches).toEqual([]);
        expect(h.sent).toEqual([]);
    });

    it('the org has no bot: no message; its settings read fails: none either', async () => {
        pref(1, { discord_work: true });
        h.db.rows('settings').splice(0);
        await tell('work', [1]);
        await settle();
        h.db.rows('settings').push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'enc:stored' } });
        h.db.failNext.push({ table: 'settings', verb: 'select', error: { code: '57014', message: 'canceled' } });
        await tell('work', [1]);
        await settle();
        expect(h.sent).toEqual([]);
        const summaries = await Promise.all(h.batches) as Array<{ stopped?: string }>;
        expect(summaries.map((s) => s.stopped)).toEqual(['no_bot', 'read_failed']);
    });
});

describe('once an hour per member, source and kind', () => {
    it('two notices from one source and kind: one message; another source, or another kind: its own', async () => {
        pref(1, { discord_work: true, discord_trade: true });
        await tell('work', [1], { source: 'finance', type: 'a' });
        await tell('work', [1], { source: 'finance', type: 'b' });
        await tell('work', [1], { source: 'warehouse', type: 'c' });
        await tell('trade', [1], { source: 'finance', type: 'd' });
        await settle();
        expect(h.sent).toHaveLength(3);
    });
});
