import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

process.env.APP_URL = 'https://alpha.myrsi.org';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// What a private message says. Discord is a third party with no permission model of ours, so a message is
// `roomPostOf(title, link)` (lib/db/notificationRooms.ts): the notice's own fixed title and an absolute https link on the
// org's address, or no link; never the body, the metadata or words per recipient. The REAL notify() and
// lib/db/notificationDm.ts over a row store hand the sender its payload; the REAL sender (lib/discord.ts) then posts the
// content and flags only, mentions suppressed whatever the payload says.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    payloads: [] as Array<Record<string, unknown>>,
    batches: [] as Array<Promise<unknown>>,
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
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: 'UTC', dateFormat: null }]))),
}));
vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: vi.fn(async (org: string | undefined) => (org ? 'bot-token' : null)) }));
vi.mock('../lib/discord', async () => {
    const actual = await vi.importActual<typeof import('../lib/discord')>('../lib/discord');
    return {
        ...actual,
        sendDiscordDirectMessage: vi.fn(async (_org: string, _id: string, cached: string | null, payload: Record<string, unknown>) => {
            h.payloads.push(payload);
            return { outcome: 'sent', channelId: cached ?? '900000000000000001' };
        }),
        realSendDiscordDirectMessage: actual.sendDiscordDirectMessage,
    };
});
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

// Warm the module notify() imports lazily: cold, under coverage on a loaded box, the import outlasts settle() and its message lands in the next test.
await import('../lib/db/notificationDm');
const { notify } = await import('../lib/db/notifications');
const discord = await import('../lib/discord') as unknown as { realSendDiscordDirectMessage: typeof import('../lib/discord').sendDiscordDirectMessage };

const ORG = 'org-dm-words';
const ME = 7;
let seq = 0;
async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 0));
    await vi.dynamicImportSettled();
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(h.batches);
}
const tell = (more: Record<string, unknown>) => notify({
    organizationId: ORG, to: { users: [ME] }, kind: 'fyi', category: 'work', type: `words_${++seq}`, title: 'A payout request', ...more,
} as Parameters<typeof notify>[0]);

afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
    h.db.reset();
    h.payloads = [];
    h.batches = [];
    h.db.rows('settings').push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'enc:stored' } });
    h.db.rows('organizations').push({ id: ORG, slug: 'alpha' });
    h.db.rows('users').push({ id: ME, organization_id: ORG, discord_id: '100000000000000007', deleted_at: null });
    h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: ME, discord_work: true, discord_dm_channel_id: null, discord_failed_at: null });
});

describe('the title and an absolute link, nothing else', () => {
    it('a view key: the title, then the link on the org\'s address; mentions suppressed; no preview card', async () => {
        await tell({ link: 'finances' });
        await settle();
        expect(h.payloads).toEqual([{ content: 'A payout request\nhttps://alpha.myrsi.org/?view=finances', allowed_mentions: { parse: [] }, flags: 4 }]);
    });

    it('a record address opens that record', async () => {
        await tell({ link: '?view=requests&request=42' });
        await settle();
        expect(h.payloads[0].content).toBe('A payout request\nhttps://alpha.myrsi.org/?view=requests&request=42');
    });

    it('never the body, the metadata or words per recipient', async () => {
        await tell({
            link: 'finances', body: 'BODY 4,000 aUEC for Jane', metadata: { amount: 'META-4000', reason: 'META-REASON' },
            perRecipient: () => ({ title: 'PER-RECIPIENT words for 7', body: 'PER-RECIPIENT body' }),
        });
        await settle();
        expect(h.payloads).toHaveLength(1);
        const content = String(h.payloads[0].content);
        expect(content).toBe('A payout request\nhttps://alpha.myrsi.org/?view=finances');
        for (const word of ['BODY', 'Jane', 'META', 'PER-RECIPIENT', '4,000']) expect(content).not.toContain(word);
    });

    it('no address set and none saved: the title alone, never a guessed link', async () => {
        vi.stubEnv('APP_URL', '');
        await tell({ link: 'finances' });
        await settle();
        expect(h.payloads[0].content).toBe('A payout request');
    });

    it.each([
        ['a script is never linked', 'javascript:alert(1)', /^A payout request$/],
        ['the saved address is, when APP_URL is not set', 'http://192.168.1.20:3000', /^A payout request\nhttp:\/\/192\.168\.1\.20:3000\//],
    ])('%s', async (_, appUrl, says) => {
        vi.stubEnv('APP_URL', '');
        h.db.rows('settings').push({ organization_id: ORG, key: 'systemConfig', value: { appUrl } });
        await tell({ link: 'finances' });
        await settle();
        expect(String(h.payloads[0].content)).toMatch(says);
    });

    it('a title with markup or a mention is shown as written, and pings nobody', async () => {
        const title = '@everyone <@123456789012345678> **now**';
        await tell({ title, link: null });
        await settle();
        const { roomPostOf } = await import('../lib/db/notificationRooms');
        expect(h.payloads).toEqual([roomPostOf(title, null)]);
        expect(h.payloads[0]).toMatchObject({ allowed_mentions: { parse: [] } });
        expect(String(h.payloads[0].content)).not.toMatch(/(^|[^\\])<@/);
        expect(String(h.payloads[0].content)).not.toMatch(/(^|[^\\])\*\*/);
    });
});

describe('the sender posts the content and flags only, mentions suppressed', () => {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    beforeEach(() => {
        bodies.length = 0;
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
            bodies.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
            return { ok: true, status: 200, json: async () => ({ id: '900000000000000002' }) } as unknown as Response;
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('whatever else the payload carries, Discord gets content, flags and an empty mention parse', async () => {
        const payload = { content: 'A payout request', flags: 4, allowed_mentions: { parse: ['everyone', 'users'] }, embeds: [{ title: 'x' }], tts: true };
        const res = await discord.realSendDiscordDirectMessage(ORG, '100000000000000007', null, payload as unknown as { content: string; flags: number });
        expect(res).toEqual({ outcome: 'sent', channelId: '900000000000000002' });
        expect(bodies.map((b) => b.url)).toEqual([
            'https://discord.com/api/v10/users/@me/channels',
            'https://discord.com/api/v10/channels/900000000000000002/messages',
        ]);
        expect(bodies[0].body).toEqual({ recipient_id: '100000000000000007' });
        expect(bodies[1].body).toEqual({ content: 'A payout request', flags: 4, allowed_mentions: { parse: [] } });
    });
});
