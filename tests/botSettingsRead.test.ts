// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// "No bot" is a claim. The real lib/secrets.ts and the real lib/commsBot/link.ts over a stubbed settings read: a read that FAILED is the panel's 500 and Turn on's words, never "This org has
// no bot yet" over a row that is on. botTurnOn and botNoSecrets fake the secrets, so neither can see this. A value that cannot be decrypted is not a failed read: that field is unread, the
// org's real state, which BotSection draws with Turn off still there.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const GUILD = '200000000000000002';

const h = vi.hoisted(() => ({
    settings: [] as Array<{ key: string; value: unknown }>,
    settingsError: null as null | { code: string; message: string },
    linkWrites: 0,
    fetches: 0,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const row = { enabled: true, application_id: '100000000000000001', guild_id: GUILD, state: 'live', keep_op_channels: false, updated_at: 't' };
    const links = () => {
        const b: any = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({ data: row, error: null });
        b.upsert = () => { h.linkWrites += 1; return Promise.resolve({ error: null }); };
        b.update = () => { h.linkWrites += 1; return b; };
        return b;
    };
    const { withJsonPathItems } = await import('./helpers/fakePostgrest');
    const settings = () => {
        const b: any = {};
        let cols = '';
        b.select = (c: string) => { cols = c; return b; };
        b.eq = () => b;
        // The rows of the keys asked for, each answering the select's JSON paths as PostgREST does.
        b.in = async (_col: string, keys: string[]) => ({ data: h.settingsError ? null : h.settings.filter((r) => keys.includes(r.key)).map((r) => withJsonPathItems(r, cols)), error: h.settingsError });
        return b;
    };
    return { ...actual, supabase: { from: (table: string) => (table === 'settings' ? settings() : links()) } };
});
vi.mock('../lib/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db')>();
    const common = await import('../lib/db/common');
    return { ...actual, supabase: common.supabase };
});

const { readBotPanel, turnBotOn } = await import('../lib/commsBot/link');
const { readBotSecrets } = await import('../lib/secrets');
const { encryptSecret } = await import('../lib/crypto');
const words = await import('../lib/commsBot/words');

const UNREAD = 'The bot could not be saved or read. Try again in a moment.';
// A value carrying the encrypted prefix whose payload is not a real ciphertext (as tests/orgSecretFieldIsolation.test.ts).
const CORRUPT = 'enc:AAAAAAAAAAAAAAAAAAAAAA==:BBBBBBBBBBBBBBBBBBBBBB==:Q09SUlVQVA==';

beforeEach(() => {
    h.settings = [];
    h.settingsError = null;
    h.linkWrites = 0;
    h.fetches = 0;
    vi.stubGlobal('fetch', async () => { h.fetches += 1; return new Response('{}', { status: 503 }); });
});

describe('a settings read that failed', () => {
    beforeEach(() => { h.settingsError = { code: '57014', message: 'canceling statement due to statement timeout' }; });

    it('the panel throws in words: the screen says it could not load, never that there is no bot', async () => {
        await expect(readBotPanel(ORG)).rejects.toThrow(UNREAD);
    });

    it('what reaches a screen is words, never the database\'s', async () => {
        const failure = await readBotPanel(ORG).catch((e: unknown) => e);
        expect(JSON.stringify((failure as Error).message)).not.toMatch(/57014|canceling|statement/);
    });

    it('Turn on says it could not read, asks nothing of Discord and writes nothing', async () => {
        const answer = await turnBotOn(ORG, 5).then((a) => a, (e: unknown) => e);
        expect(answer).not.toEqual({ ok: false, words: words.BOT_NO_BOT });
        expect((answer as Error).message).toBe(UNREAD);
        expect(h.fetches).toBe(0);
        expect(h.linkWrites).toBe(0);
    });
});

describe('a settings read that answered', () => {
    it('no discordConfig: no bot, and Turn on says so', async () => {
        await expect(readBotPanel(ORG)).resolves.toMatchObject({ configured: false, enabled: true, checklist: null });
        await expect(turnBotOn(ORG, 5)).resolves.toEqual({ ok: false, words: words.BOT_NO_BOT });
    });

    it('a token that cannot be decrypted is that field unread, and the panel still opens with the row', async () => {
        h.settings = [{ key: 'discordConfig', value: { botToken: CORRUPT, guildId: GUILD } }];
        await expect(readBotSecrets(ORG)).resolves.toEqual({ botToken: null, guildId: GUILD });
        await expect(readBotPanel(ORG)).resolves.toMatchObject({ configured: false, enabled: true });
    });

    it('both values, the token decrypted and the guild id as stored', async () => {
        h.settings = [{ key: 'discordConfig', value: { botToken: encryptSecret('bot-token'), guildId: GUILD, clientSecret: CORRUPT } }];
        await expect(readBotSecrets(ORG)).resolves.toEqual({ botToken: 'bot-token', guildId: GUILD });
    });

    it('no org: it refuses rather than read', async () => {
        await expect(readBotSecrets('')).rejects.toThrow('organizationId is required');
    });
});
