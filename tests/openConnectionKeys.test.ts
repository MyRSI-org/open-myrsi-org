// The keys of the services: who may set them, what is said about them, and that none is ever given back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ rows: {} as Record<string, unknown>, dropped: [] as string[], audit: [] as unknown[], wrote: [] as unknown[][], tokenAnswer: { status: 200, body: {} as unknown }, bot: { ok: true, status: 200 }, botOn: false }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { from: (table: string) => {
        const eq: Record<string, unknown> = {};
        let gone = false;
        let put: { key?: string; value?: unknown } | null = null;
        const q: Record<string, unknown> = {
            select: () => q, is: () => q, in: () => q, eq: (c: string, v: unknown) => { eq[c] = v; return q; },
            delete: () => { gone = true; return q; }, upsert: (r: { key: string; value: unknown }) => { put = r; return q; }, update: (r: { value: unknown }) => { put = r; return q; },
            maybeSingle: async () => table === 'users' ? { data: { role_id: eq.id === 1 ? 'admin' : 'other' }, error: null } : { data: Object.hasOwn(w.rows, String(eq.key)) ? { value: w.rows[String(eq.key)] } : null, error: null },
            then: (ok: (v: unknown) => unknown) => {
                if (gone) { w.dropped.push(String(eq.key)); delete w.rows[String(eq.key)]; }
                if (put) w.rows[put.key ?? String(eq.key)] = put.value;
                return Promise.resolve({ data: Object.entries(w.rows).map(([key, value]) => ({ key, value })), error: null }).then(ok);
            },
        };
        return q;
    } },
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 'admin' }));
vi.mock('../lib/audit', async (real) => ({ ...(await real<typeof import('../lib/audit')>()), securityAudit: (f: unknown) => { w.audit.push(f); } }));
vi.mock('../lib/db/system', () => {
    const set = (key: string) => async (...a: unknown[]) => { w.wrote.push([key, a[0]]); w.rows[key] = { ...(w.rows[key] as object | undefined), ...(a[0] as object) }; };
    return { updateDiscordSettings: set('discordConfig'), updateRadioConfig: set('radioConfig'), updateStarCommsConfig: set('starCommsConfig'), updateAIConfig: async (c: { apiKey: string }) => { w.wrote.push(['geminiKey', c]); w.rows.geminiKey = c.apiKey; } };
});
vi.mock('../lib/db/commsDiscord', () => ({ isDiscordBotOn: async () => w.botOn }));
vi.mock('../lib/discord', async (real) => ({
    ...(await real<typeof import('../lib/discord')>()),
    discordFetch: async () => new Response(JSON.stringify(w.tokenAnswer.body), { status: w.tokenAnswer.status }),
    readBotApplication: async () => w.bot,
    listGuildChannels: async () => ({ channels: [], error: null, guildName: 'Lyra' }),
}));
vi.mock('../lib/secrets', async (real) => {
    const secrets = await real<typeof import('../lib/secrets')>();
    // The one field is read by its path, which the rows above do not do.
    return { ...secrets, getOrgSecret: async (...a: Parameters<typeof secrets.getOrgSecret>) => (a[1] === 'DISCORD_BOT_TOKEN' ? (w.rows.discordConfig as { botToken?: string } | undefined)?.botToken ?? null : secrets.getOrgSecret(...a)) };
});
vi.mock('../lib/radio', () => ({ readLiveKitRooms: async () => ({ configured: true, source: 'unavailable', checkedAt: '', reason: 'refused' }) }));
vi.mock('../lib/starcomms', () => ({ getStarCommsStatus: async () => ({ configured: true, source: 'live', nets: [{}, {}] }) }));

const { encryptSecret, isCiphertext } = await import('../lib/crypto');
const { clearConnectionKeys, connectionKeys, saveConnectionKeys, testConnection } = await import('../lib/connectionKeys');
const { uexKey } = await import('../lib/uexKey');
const { readSavedLiveKit } = await import('../lib/liveKitAddress');
const { buildConnectSrc, connectSrcSources } = await import('../lib/cspConnectSrc');
const { CONNECTION_KEY_ACTION_NAMES } = await import('../api/actions/connectionKeys');
const { CLIENT_DENIED_ACTIONS, fullPermissionMap } = await import('../api/services');
const { memberSettingsOf, SERVER_ONLY_SETTING_KEYS } = await import('../lib/settingsKeys');

const ADMIN = 1, OTHER = 2;
const NAMES = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID', 'LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'STARCOMMS_BASE_URL', 'STARCOMMS_API_KEY', 'GEMINI_API_KEY', 'UEX_API_KEY'];
beforeEach(() => {
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'an-encryption-key-for-this-test-only-0000');
    for (const n of NAMES) vi.stubEnv(n, '');
    Object.assign(w, { rows: {}, dropped: [], audit: [], wrote: [], tokenAnswer: { status: 200, body: {} }, bot: { ok: true, status: 200 }, botOn: false });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in a test'); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const read = async () => { const r = await connectionKeys(ADMIN); if (!r.mayChange) throw new Error('refused'); return r.services; };
const field = async (id: keyof Awaited<ReturnType<typeof read>>, name: string) => (await read())[id].find((f) => f.name === name)!;

describe('who may', () => {
    it('each stands behind the permission sets permission, and is refused to a client by name', () => {
        expect(CONNECTION_KEY_ACTION_NAMES).toHaveLength(4);
        for (const a of CONNECTION_KEY_ACTION_NAMES) { expect(fullPermissionMap[a], a).toBe('admin:config:roles'); expect([...CLIENT_DENIED_ACTIONS], a).toContain(a); }
    });
    it('that permission is not enough: without the Admin role nothing is told, saved, removed or tried', async () => {
        expect(await connectionKeys(OTHER)).toEqual({ mayChange: false });
        for (const act of [() => saveConnectionKeys(OTHER, 'uex', { apiKey: 'k' }), () => clearConnectionKeys(OTHER, 'uex'), () => testConnection(OTHER, 'uex')]) {
            await expect(act()).rejects.toMatchObject({ httpStatus: 403, message: 'Admin role required.' });
        }
        expect([w.wrote, w.rows]).toEqual([[], {}]);
    });
});

describe('what is told', () => {
    it('a key in the server settings wins and is locked; a saved one is only said to be there; one that does not open says so', async () => {
        vi.stubEnv('DISCORD_CLIENT_SECRET', 'from-the-server');
        w.rows = { discordConfig: { clientId: '123456789012345678', clientSecret: encryptSecret('hidden-one'), botToken: encryptSecret('hidden-two') }, radioConfig: { url: 'wss://voice.example.org', apiKey: 'enc:v1:bm90IGEga2V5' } };
        expect(await field('discord', 'clientSecret')).toEqual({ name: 'clientSecret', state: 'server', locked: true, value: null });
        expect(await field('discord', 'clientId')).toEqual({ name: 'clientId', state: 'saved', locked: false, value: '123456789012345678' });
        expect(await field('discord', 'botToken')).toEqual({ name: 'botToken', state: 'saved', locked: false, value: null });
        expect((await field('livekit', 'apiKey')).value).toBeNull();
        expect(await field('livekit', 'apiSecret')).toMatchObject({ state: 'none' });
        expect(JSON.stringify(await connectionKeys(ADMIN))).not.toMatch(/hidden|from-the-server|enc:/);
    });
    it('one half of Star Comms on the server locks the other half here too', async () => {
        vi.stubEnv('STARCOMMS_API_KEY', 'half');
        expect(await field('starcomms', 'baseUrl')).toMatchObject({ state: 'none', locked: true });
        await expect(saveConnectionKeys(ADMIN, 'starcomms', { baseUrl: 'https://shard.example.org', apiKey: 'k' })).rejects.toThrow('server\'s settings');
    });
});

describe('saving', () => {
    it('a Discord pair that Discord refuses, or could not be asked about, is not saved', async () => {
        const pair = { clientId: '123456789012345678', clientSecret: 'typed-secret' };
        w.tokenAnswer = { status: 401, body: { error: 'invalid_client' } };
        await expect(saveConnectionKeys(ADMIN, 'discord', pair)).rejects.toThrow('does not accept');
        w.tokenAnswer = { status: 502, body: null };
        await expect(saveConnectionKeys(ADMIN, 'discord', pair)).rejects.toThrow('No answer from Discord');
        await expect(saveConnectionKeys(ADMIN, 'discord', { clientId: '123456789012345678' })).rejects.toThrow('of the same Discord app');
        w.bot = { ok: false, status: 401 };
        await expect(saveConnectionKeys(ADMIN, 'discord', { botToken: 'typed-token' })).rejects.toThrow('does not accept this bot token');
        expect(w.wrote).toEqual([]);
        Object.assign(w, { bot: { ok: true, status: 200 }, tokenAnswer: { status: 200, body: { access_token: 'theirs' } } });
        const done = await saveConnectionKeys(ADMIN, 'discord', { ...pair, botToken: 'typed-token' });
        expect(done.test).toEqual({ ok: true, words: 'The bot is in Lyra.' });
        expect(JSON.stringify([done, w.audit])).not.toMatch(/typed-|theirs/);
        expect(w.audit).toContainEqual(expect.objectContaining({ event: 'connection_keys.saved', service: 'discord', fields: ['clientId', 'clientSecret', 'botToken'] }));
    });
    it('a new voice address needs its keys again, and an address inside the network is refused', async () => {
        w.rows = { radioConfig: { url: 'wss://voice.example.org', apiKey: encryptSecret('a'), apiSecret: encryptSecret('b') } };
        await expect(saveConnectionKeys(ADMIN, 'livekit', { url: 'wss://other.example.org' })).rejects.toThrow('requires the key and secret again');
        // One that no longer opens, after the encryption key was changed, would still go to the new address.
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'another-encryption-key-for-this-test-1111');
        await expect(saveConnectionKeys(ADMIN, 'livekit', { url: 'wss://other.example.org' })).rejects.toThrow('requires the key and secret again');
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'an-encryption-key-for-this-test-only-0000');
        for (const url of ['wss://127.0.0.1', 'https://localhost']) await expect(saveConnectionKeys(ADMIN, 'livekit', { url, apiKey: 'a', apiSecret: 'b' })).rejects.toThrow('Enter a public');
        await expect(saveConnectionKeys(ADMIN, 'starcomms', { baseUrl: 'https://169.254.169.254', apiKey: 'a' })).rejects.toThrow('Enter a public');
        expect(w.wrote).toEqual([]);
        expect((await saveConnectionKeys(ADMIN, 'livekit', { url: 'wss://other.example.org', apiKey: 'a', apiSecret: 'b' })).test.ok).toBe(false);
    });
    it('the UEX key is encrypted, used, and wins nothing over the server\'s own', async () => {
        await saveConnectionKeys(ADMIN, 'uex', { apiKey: 'typed-uex' });
        expect(isCiphertext(String(w.rows.uexKey))).toBe(true);
        expect(await uexKey()).toBe('typed-uex');
        vi.stubEnv('UEX_API_KEY', 'server-uex');
        expect(await uexKey()).toBe('server-uex');
        await expect(saveConnectionKeys(ADMIN, 'uex', { apiKey: 'again' })).rejects.toThrow('server\'s settings');
        expect(SERVER_ONLY_SETTING_KEYS).toContain('uexKey');
        expect(memberSettingsOf(w.rows)).toEqual({});
    });
    it('what cannot be a key is refused', async () => {
        for (const [service, values] of [['uex', { apiKey: 'two words' }], ['uex', { apiKey: ' ' }], ['uex', { other: 'x' }], ['uex', null], ['nobody', { apiKey: 'x' }], ['discord', { guildId: '12' }], ['uex', { apiKey: 'x'.repeat(1001) }]] as const) {
            await expect(saveConnectionKeys(ADMIN, service, values), JSON.stringify([service, values])).rejects.toMatchObject({ name: 'BadRequest' });
        }
        expect(w.rows).toEqual({});
    });
});

describe('the voice server a page may reach', () => {
    const own = () => connectSrcSources('').filter((s) => s.includes('example.org'));
    beforeEach(async () => { await readSavedLiveKit(); });
    it('follows a saved address and its removal without a restart, and the server\'s own wins', async () => {
        expect(own()).toEqual([]);
        await saveConnectionKeys(ADMIN, 'livekit', { url: 'wss://voice.example.org', apiKey: 'a', apiSecret: 'b' });
        expect(own()).toEqual(['https://voice.example.org', 'wss://voice.example.org']);
        vi.stubEnv('LIVEKIT_URL', 'wss://server.example.org');
        expect(own()).toEqual(['https://server.example.org', 'wss://server.example.org']);
        vi.stubEnv('LIVEKIT_URL', '');
        await clearConnectionKeys(ADMIN, 'livekit');
        expect(own()).toEqual([]);
    });
    it('a saved value that is no plain https or wss address adds nothing to the header', async () => {
        const without = buildConnectSrc('');
        for (const url of ['wss://*.example.org', 'http://voice.example.org', 'ws://voice.example.org', 'javascript:alert(1)', "wss://voice.example.org; script-src *", "wss://a.example.org 'unsafe-inline'", 'wss://a.example.org,https://b.example.org', 'wss://a.example.org\r\nX-Other: 1', 'not an address', 7, null, { a: 1 }]) {
            w.rows = { radioConfig: { url } };
            await readSavedLiveKit();
            const now = buildConnectSrc('');
            expect(now === without || /^( (https|wss):\/\/[a-z0-9.-]+){2}$/.test(now.slice(without.length)), String(url)).toBe(true);
            expect(now, String(url)).not.toMatch(/;|\r|\n|unsafe|script-src|X-Other|b\.example|\*\.example/);
        }
        // Only its host is ever taken: what follows the host is not.
        w.rows = { radioConfig: { url: 'wss://voice.example.org/path?x=1' } };
        await readSavedLiveKit();
        expect(own()).toEqual(['https://voice.example.org', 'wss://voice.example.org']);
    });
});

describe('removing', () => {
    it('the bot goes once it is off, and the pair everyone signs in with stays', async () => {
        w.botOn = true;
        await expect(clearConnectionKeys(ADMIN, 'discord')).rejects.toThrow('Turn the bot off before');
        w.botOn = false;
        await clearConnectionKeys(ADMIN, 'discord');
        expect(w.wrote).toEqual([['discordConfig', { botToken: '', guildId: '' }]]);
    });
    it('an older Gemini key beside the other settings goes too, and those settings stay', async () => {
        w.rows = { geminiKey: encryptSecret('new'), aiConfig: { enabled: true, model: 'gemini-2.5-flash', apiKey: encryptSecret('old') } };
        const after = await clearConnectionKeys(ADMIN, 'gemini');
        expect(w.rows).toEqual({ aiConfig: { enabled: true, model: 'gemini-2.5-flash' } });
        expect(after.mayChange && after.services.gemini[0].state).toBe('none');
    });
});
