import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// A notice in the org's channel (lib/db/notificationRooms.ts postNoticeToRoom, roomPostOf)
// =============================================================================
// A Discord channel is a third party: what crosses is the notice's title and an absolute link into the app, nobody
// mentioned, through the channel's queue, at most once an hour per source and kind. Every way it can go is an
// honest outcome, never a throw: no channel, no bot, a failure, throttled, posted.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/roomsFakeDb').RoomsDbState,
    token: 'bot-token' as string | null,
    order: [] as string[],
    sent: [] as Array<{ channelId: string; body: unknown; organizationId: string | undefined }>,
    sendResult: { messageId: '900000000000000001' } as { messageId?: string; error?: string; unconfirmed?: true },
    sendThrows: false,
}));

vi.mock('../lib/db/common.js', async () => {
    const { fakeRoomsSupabase } = await import('./fixtures/roomsFakeDb');
    return { supabase: { from: (t: string) => fakeRoomsSupabase(h.db).from(t) } };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => h.token }));
vi.mock('../lib/discord.js', () => ({
    enqueueChannelPost: async <T,>(channelId: string, fn: () => Promise<T>): Promise<T> => {
        h.order.push(`queue:${channelId}`);
        const out = await fn();
        h.order.push(`dequeued:${channelId}`);
        return out;
    },
    sendDiscordChannelMessage: async (channelId: string, body: unknown, organizationId?: string) => {
        h.order.push(`send:${channelId}`);
        if (h.sendThrows) throw new Error('socket hung up');
        h.sent.push({ channelId, body, organizationId });
        return h.sendResult;
    },
}));

const { roomsDbState, seedOrg, setBotToken } = await import('./fixtures/roomsFakeDb');
const { postNoticeToRoom, roomPostOf, RoomThrottle, ROOM_THROTTLE_MS } = await import('../lib/db/notificationRooms');

const WORK = '300000000000000001';
const TRADE = '300000000000000002';
/** The stored token as the row holds it (encrypted at rest); only its presence is read with the channel. */
const STORED_TOKEN = 'enc:aXY=:dGFn:Ym90';
const T0 = new Date('2026-10-29T12:00:00Z').getTime();
let n = 0;
let org = '';

const notice = (over: Partial<{ title: string; link: string | null; source: string | null; type: string }> = {}) => ({
    title: 'A finance approval is waiting', link: '?view=finances&page=desk', source: 'finance', type: 'finance_approval', ...over,
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db = roomsDbState();
    h.token = 'bot-token';
    h.order = [];
    h.sent = [];
    h.sendResult = { messageId: '900000000000000001' };
    h.sendThrows = false;
    org = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    seedOrg(h.db, { id: org, slug: 'alpha', discordConfig: { noticeWorkChannelId: WORK, noticeTradeChannelId: TRADE, eamChannelId: '300000000000000009', botToken: STORED_TOKEN }, systemConfig: { appUrl: 'https://ops.myrsi.org/' } });
});
afterEach(() => { vi.useRealTimers(); });

describe('the post: the title and an absolute link, nothing else', () => {
    it('posts exactly the title and the absolute link, mentions suppressed, no preview card, in the kind\'s channel', async () => {
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('posted');
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].channelId).toBe(WORK);
        expect(h.sent[0].organizationId).toBe(org);
        expect(h.sent[0].body).toEqual({
            content: 'A finance approval is waiting\nhttps://ops.myrsi.org/?view=finances&page=desk',
            allowed_mentions: { parse: [] },
            flags: 4,
        });
    });

    it('a view key opens its view; a notice with no link, or a link that is not a notice link, posts the title alone', async () => {
        await postNoticeToRoom(org, 'trade', notice({ link: 'marketplace', source: 'marketplace' }));
        expect((h.sent[0].body as { content: string }).content).toBe('A finance approval is waiting\nhttps://ops.myrsi.org/?view=marketplace');
        await postNoticeToRoom(org, 'work', notice({ link: null, source: 'warehouse' }));
        expect((h.sent[1].body as { content: string }).content).toBe('A finance approval is waiting');
        await postNoticeToRoom(org, 'work', notice({ link: 'https://evil.example/phish', source: 'alliances' }));
        expect((h.sent[2].body as { content: string }).content).toBe('A finance approval is waiting');
    });

    it('with no address for the org the post carries no link, never a guessed one', async () => {
        const bare = '00000000-0000-4000-8000-0000000000ff';
        seedOrg(h.db, { id: bare, slug: null, discordConfig: { noticeWorkChannelId: WORK, botToken: STORED_TOKEN } });
        expect(await postNoticeToRoom(bare, 'work', notice())).toBe('posted');
        expect((h.sent[0].body as { content: string }).content).toBe('A finance approval is waiting');
    });

    it('roomPostOf: a mention in the words never pings, the title is one line shown as written, and only a web address is kept', () => {
        const post = roomPostOf('@everyone **Pay** <@&123456789012345678>\nnow', 'https://ops.myrsi.org/?view=finances');
        expect(post.allowed_mentions).toEqual({ parse: [] });
        expect(Object.keys(post).sort()).toEqual(['allowed_mentions', 'content', 'flags']);
        expect(post.content).toBe('@everyone \\*\\*Pay\\*\\* \\<@&123456789012345678> now\nhttps://ops.myrsi.org/?view=finances');
        expect(roomPostOf('> # quoted', null).content).toBe('\\> # quoted');
        expect(roomPostOf('T', 'http://ops.myrsi.org/?view=x').content).toBe('T\nhttp://ops.myrsi.org/?view=x');
        expect(roomPostOf('T', '?view=finances').content).toBe('T');
        expect(roomPostOf('T', 'javascript:alert(1)').content).toBe('T');
        expect(roomPostOf('x'.repeat(500), null).content.length).toBeLessThanOrEqual(200);
    });

    it('roomPostOf: a masked link, a spoiler, underline, strike, code and a leading heading or list marker are shown as written', () => {
        expect(roomPostOf('[x](https://e)', null).content).toBe('\\[x\\](https:\u200B//e)');
        expect(roomPostOf('||x||', null).content).toBe('\\|\\|x\\|\\|');
        expect(roomPostOf('__x__', null).content).toBe('\\_\\_x\\_\\_');
        expect(roomPostOf('~~x~~', null).content).toBe('\\~\\~x\\~\\~');
        expect(roomPostOf('`x`', null).content).toBe('\\`x\\`');
        expect(roomPostOf('a\\b', null).content).toBe('a\\\\b');
        expect(roomPostOf('# x', null).content).toBe('\\# x');
        expect(roomPostOf('- x', null).content).toBe('\\- x');
        // A leading number and dot is an ordered list to Discord; a number elsewhere, or one with no space after, is words.
        expect(roomPostOf('1. Muster at the hangar', null).content).toBe('1\\. Muster at the hangar');
        expect(roomPostOf('12. x', null).content).toBe('12\\. x');
        expect(roomPostOf('Op 1. Muster', null).content).toBe('Op 1. Muster');
        expect(roomPostOf('1.5 tonnes', null).content).toBe('1.5 tonnes');
    });

    it('roomPostOf: a web address in the words is shown, never a live link; the only link in a post is the org\'s', () => {
        const ORG_LINK = 'https://ops.myrsi.org/?view=finances';
        const post = roomPostOf('Approve at http://evil.example/pay or https://evil.example/x', ORG_LINK);
        expect(post.content).toBe(`Approve at http:\u200B//evil.example/pay or https:\u200B//evil.example/x\n${ORG_LINK}`);
        expect(post.content.match(/[a-z][a-z0-9+.-]*:\/\//gi)).toEqual(['https://']);
        expect(post.content.endsWith(`\n${ORG_LINK}`)).toBe(true);
        const masked = roomPostOf('[Open the approval](https://evil.example/pay)', null).content;
        expect(masked).toBe('\\[Open the approval\\](https:\u200B//evil.example/pay)');
        expect(roomPostOf('steam://run/1 <https://evil.example>', null).content).not.toMatch(/:\/\//);
    });
});

describe('through the channel queue', () => {
    it('the send runs inside the channel\'s queue, never beside it', async () => {
        await postNoticeToRoom(org, 'work', notice());
        expect(h.order).toEqual([`queue:${WORK}`, `send:${WORK}`, `dequeued:${WORK}`]);
    });
});

describe('every way it can go is an honest outcome', () => {
    it('no channel: none set for the kind, a value that is not a channel id, the emergency category, or another kind\'s channel', async () => {
        expect(await postNoticeToRoom(org, 'about_me', notice())).toBe('no_channel');
        const junk = '00000000-0000-4000-8000-0000000000fe';
        seedOrg(h.db, { id: junk, slug: 'junk', discordConfig: { noticeOpsDutyChannelId: '#general' } });
        expect(await postNoticeToRoom(junk, 'ops_duty', notice())).toBe('no_channel');
        expect(await postNoticeToRoom(org, 'emergency' as never, notice())).toBe('no_channel');
        const none = '00000000-0000-4000-8000-0000000000fd';
        seedOrg(h.db, { id: none, slug: 'none' });
        expect(await postNoticeToRoom(none, 'work', notice())).toBe('no_channel');
        expect(h.sent).toHaveLength(0);
        expect(h.order).toEqual([]);
    });

    it('no bot: the org\'s settings hold no bot token; nothing queued or sent', async () => {
        setBotToken(h.db, org, null);
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('no_bot');
        expect(h.order).toEqual([]);
    });

    it('failed, never no_bot: the org has a bot but its token did not come back (the secrets read failed)', async () => {
        h.token = null;
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('failed');
        expect(h.order).toEqual([]);
        expect(h.sent).toHaveLength(0);
    });

    it('failed: Discord refused, the send threw, or the org\'s settings could not be read (never a guess at "no channel")', async () => {
        h.sendResult = { error: 'Missing Access' };
        expect(await postNoticeToRoom(org, 'work', notice({ source: 'a' }))).toBe('failed');
        h.sendResult = { messageId: '900000000000000001' };
        h.sendThrows = true;
        expect(await postNoticeToRoom(org, 'work', notice({ source: 'b' }))).toBe('failed');
        h.sendThrows = false;
        h.db.errors.add('settings');
        expect(await postNoticeToRoom(org, 'work', notice({ source: 'c' }))).toBe('failed');
    });

    it('a notice that was not posted does not hold the hour: the next one may post', async () => {
        setBotToken(h.db, org, null);
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('no_bot');
        setBotToken(h.db, org, STORED_TOKEN);
        h.token = null;
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('failed');
        h.token = 'bot-token';
        h.sendResult = { error: 'Missing Access' };
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('failed');
        h.sendResult = { messageId: '900000000000000001' };
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('posted');
    });

    it('unconfirmed: a post whose answer was lost may be in the channel, so it keeps the hour and the next one is throttled', async () => {
        h.sendResult = { error: 'Could not reach the Discord API.', unconfirmed: true };
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('unconfirmed');
        h.sendResult = { messageId: '900000000000000001' };
        expect(await postNoticeToRoom(org, 'work', notice({ title: 'Another approval is waiting' }))).toBe('throttled');
        expect(h.sent).toHaveLength(1);
        vi.setSystemTime(T0 + ROOM_THROTTLE_MS);
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('posted');
        expect(h.sent).toHaveLength(2);
    });
});

describe('once an hour per source and kind', () => {
    it('a second notice from the same source and kind inside the hour is throttled; after the hour it posts', async () => {
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('posted');
        expect(await postNoticeToRoom(org, 'work', notice({ title: 'Another approval is waiting', type: 'other_type' }))).toBe('throttled');
        vi.setSystemTime(T0 + ROOM_THROTTLE_MS - 1);
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('throttled');
        vi.setSystemTime(T0 + ROOM_THROTTLE_MS);
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('posted');
        expect(h.sent).toHaveLength(2);
    });

    it('another source, another kind or another org is its own hour', async () => {
        expect(await postNoticeToRoom(org, 'work', notice())).toBe('posted');
        expect(await postNoticeToRoom(org, 'work', notice({ source: 'warehouse' }))).toBe('posted');
        expect(await postNoticeToRoom(org, 'trade', notice())).toBe('posted');
        const other = '00000000-0000-4000-8000-0000000000fc';
        seedOrg(h.db, { id: other, slug: 'other', discordConfig: { noticeWorkChannelId: WORK, botToken: STORED_TOKEN } });
        expect(await postNoticeToRoom(other, 'work', notice())).toBe('posted');
    });

    it('without a source the notice type is the key: the same type is throttled, another type posts', async () => {
        expect(await postNoticeToRoom(org, 'work', notice({ source: null, type: 'duty_watch_gap' }))).toBe('posted');
        expect(await postNoticeToRoom(org, 'work', notice({ source: null, type: 'duty_watch_gap' }))).toBe('throttled');
        expect(await postNoticeToRoom(org, 'work', notice({ source: '  ', type: 'duty_watch_gap' }))).toBe('throttled');
        expect(await postNoticeToRoom(org, 'work', notice({ source: null, type: 'gov_notice' }))).toBe('posted');
    });

    it('two calls in the same moment post once', async () => {
        const outcomes = await Promise.all([postNoticeToRoom(org, 'work', notice()), postNoticeToRoom(org, 'work', notice())]);
        expect(outcomes.sort()).toEqual(['posted', 'throttled']);
        expect(h.sent).toHaveLength(1);
    });

    it('the throttle is a bounded map: past the bound the expired keys go first, then the oldest', () => {
        const t = new RoomThrottle(1_000, 3);
        expect(t.claim('a', 0)).toBe(true);
        expect(t.claim('b', 10)).toBe(true);
        expect(t.claim('c', 20)).toBe(true);
        expect(t.claim('d', 30)).toBe(true);
        expect(t.size).toBe(3);
        expect(t.claim('b', 40)).toBe(false);
        expect(t.claim('a', 40)).toBe(true);
        expect(t.size).toBe(3);
        expect(t.claim('e', 5_000)).toBe(true);
        expect(t.size).toBe(1);
        t.release('e', 4_999);
        expect(t.claim('e', 5_001)).toBe(false);
        t.release('e', 5_000);
        expect(t.claim('e', 5_001)).toBe(true);
    });
});
