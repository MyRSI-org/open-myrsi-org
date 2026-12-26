import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.APP_URL = 'https://alpha.myrsi.org';

// =============================================================================
// postAnnouncementToRoom (lib/db/notificationRooms.ts)
// =============================================================================
// A member's own choice to announce a certificate, posted once in the org's About me channel; posted, no_channel,
// no_bot, failed.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/roomsFakeDb').RoomsDbState,
    token: 'bot-token' as string | null,
    queued: [] as string[],
    sent: [] as Array<{ channelId: string; body: { content: string; allowed_mentions: unknown } }>,
    sendResult: { messageId: '900000000000000001' } as { messageId?: string; error?: string },
}));

vi.mock('../lib/db/common.js', async () => {
    const { fakeRoomsSupabase } = await import('./fixtures/roomsFakeDb');
    return { supabase: { from: (t: string) => fakeRoomsSupabase(h.db).from(t) } };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => h.token }));
vi.mock('../lib/discord.js', () => ({
    enqueueChannelPost: async <T,>(channelId: string, fn: () => Promise<T>): Promise<T> => {
        h.queued.push(channelId);
        return fn();
    },
    sendDiscordChannelMessage: async (channelId: string, body: { content: string; allowed_mentions: unknown }) => {
        h.sent.push({ channelId, body });
        return h.sendResult;
    },
}));

const { roomsDbState, seedOrg, setBotToken } = await import('./fixtures/roomsFakeDb');
const { postAnnouncementToRoom } = await import('../lib/db/notificationRooms');

const ORG = '00000000-0000-4000-8000-0000000000a1';
const ABOUT_ME = '300000000000000011';
const LINE = 'Kraus earned Search and Rescue II';
const STORED_TOKEN = 'enc:aXY=:dGFn:Ym90';

beforeEach(() => {
    h.db = roomsDbState();
    h.token = 'bot-token';
    h.queued = [];
    h.sent = [];
    h.sendResult = { messageId: '900000000000000001' };
    seedOrg(h.db, { id: ORG, slug: 'alpha', discordConfig: { noticeAboutMeChannelId: ABOUT_ME, noticeWorkChannelId: '300000000000000012', botToken: STORED_TOKEN } });
});

describe('postAnnouncementToRoom', () => {
    it('posted: the line and the absolute link in the About me channel, through its queue, mentions suppressed', async () => {
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: '?view=academy&certificate=12' })).toBe('posted');
        expect(h.queued).toEqual([ABOUT_ME]);
        expect(h.sent).toEqual([{
            channelId: ABOUT_ME,
            body: { content: `${LINE}\nhttps://alpha.myrsi.org/?view=academy&certificate=12`, allowed_mentions: { parse: [] }, flags: 4 },
        }]);
    });

    it('a web address in an authored line is shown, never linked: the only link is the org\'s', async () => {
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: 'Kraus earned [SAR II](https://evil.example/c) at http://evil.example', link: '?view=academy' })).toBe('posted');
        const content = h.sent[0].body.content;
        expect(content.match(/[a-z][a-z0-9+.-]*:\/\//gi)).toEqual(['https://']);
        expect(content.endsWith('\nhttps://alpha.myrsi.org/?view=academy')).toBe(true);
    });

    it('is never throttled: every announcement posts, the same member\'s and kind\'s included', async () => {
        for (let i = 0; i < 4; i++) {
            expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null })).toBe('posted');
        }
        expect(h.sent).toHaveLength(4);
    });

    it('no_channel: the kind has no channel set (another kind\'s channel is never borrowed)', async () => {
        h.db = roomsDbState();
        seedOrg(h.db, { id: ORG, slug: 'alpha', discordConfig: { noticeWorkChannelId: '300000000000000012' } });
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null })).toBe('no_channel');
        expect(h.sent).toHaveLength(0);
    });

    it('no_bot: the org\'s settings hold no bot token, and nothing is queued', async () => {
        setBotToken(h.db, ORG, null);
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null })).toBe('no_bot');
        expect(h.queued).toEqual([]);
    });

    it('failed: Discord refused, the settings could not be read, or the org has a bot whose token did not come back', async () => {
        h.sendResult = { error: 'Missing Permissions' };
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null })).toBe('failed');
        h.sendResult = { messageId: '900000000000000001' };
        h.token = null;
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null })).toBe('failed');
        expect(h.queued).toEqual([ABOUT_ME]);
        h.token = 'bot-token';
        h.db.errors.add('settings');
        expect(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null })).toBe('failed');
    });

    it('answers only the four outcomes, never throttled', async () => {
        const seen = new Set<string>();
        seen.add(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null }));
        seen.add(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null }));
        seen.add(await postAnnouncementToRoom(ORG, 'trade', { line: LINE, link: null }));
        setBotToken(h.db, ORG, null);
        seen.add(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null }));
        setBotToken(h.db, ORG, STORED_TOKEN);
        h.sendResult = { error: 'x' };
        seen.add(await postAnnouncementToRoom(ORG, 'about_me', { line: LINE, link: null }));
        expect([...seen].sort()).toEqual(['failed', 'no_bot', 'no_channel', 'posted']);
    });

    it('requires the org', async () => {
        await expect(postAnnouncementToRoom('', 'about_me', { line: LINE, link: null })).rejects.toThrow(/organizationId is required/);
    });
});
