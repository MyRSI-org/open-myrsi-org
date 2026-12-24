import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// lib/db/starcomms.ts: where the Star Comms shard address and Owner key live. The properties that
// matter: the key is encrypted at rest and never summarised, it cannot be separated from the address
// it was saved with, and "could not read it" is never reported as "not set up".

interface Call { table: string; ops: Array<[string, ...unknown[]]> }
const h = vi.hoisted(() => ({
    calls: [] as Call[],
    reply: (() => ({ data: null, error: null })) as (c: Call) => { data?: unknown; error?: unknown },
}));

vi.mock('../lib/db/common.js', () => ({
    supabase: {
        from: (table: string) => {
            const call: Call = { table, ops: [] };
            h.calls.push(call);
            const b: Record<string, unknown> = {};
            for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'upsert', 'delete', 'maybeSingle']) {
                b[m] = (...args: unknown[]) => { call.ops.push([m, ...args]); return b; };
            }
            b.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(h.reply(call)).then(ok, no);
            return b;
        },
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import {
    normalizeShardOrigin, readStarCommsConfig, getStarCommsConfigSummary, updateStarCommsConfig,
    clearStarCommsConfig, findUserIdsByDiscordIds, findDiscordIdForUser,
} from '../lib/db/starcomms';
import { encryptSecret, decryptSecret } from '../lib/crypto';

const KEY = 'scok_live_0123456789abcdef';
const URL_OK = 'https://shard.example.org';
const op = (c: Call, name: string) => c.ops.find(o => o[0] === name);
const stored = (value: unknown) => { h.reply = () => ({ data: { value }, error: null }); };

beforeEach(() => {
    h.calls = [];
    h.reply = () => ({ data: null, error: null });
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'k'.repeat(64));
    vi.stubEnv('SECRETS_ENCRYPTION_KEY_PREVIOUS', '');
    vi.stubEnv('STARCOMMS_BASE_URL', '');
    vi.stubEnv('STARCOMMS_API_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('normalizeShardOrigin', () => {
    it('keeps the origin, with a custom port, and drops everything after it', () => {
        expect(normalizeShardOrigin('https://Shard.Example.org/')).toBe(URL_OK);
        expect(normalizeShardOrigin('https://shard.example.org:8443/api/v1?x=1#y')).toBe('https://shard.example.org:8443');
    });

    it.each([
        ['plain http, which would send the key in clear text', 'http://shard.example.org'],
        ['localhost', 'https://localhost:3000'],
        ['a private address', 'https://192.168.1.10'],
        ['the cloud metadata address', 'https://169.254.169.254'],
        ['credentials in the URL', 'https://user:pass@shard.example.org'],
        ['another scheme', 'javascript:alert(1)'],
        ['a discord: link, which the shared link rule allows', 'discord://discord.com/channels/1'],
        ['nothing', ''],
        ['a non-string', 42],
    ])('refuses %s', (_what, value) => {
        expect(normalizeShardOrigin(value)).toBeNull();
    });
});

describe('saving', () => {
    it('stores only the origin and the ciphertext of the key', async () => {
        await expect(updateStarCommsConfig({ baseUrl: `${URL_OK}/panel`, apiKey: `  ${KEY}\n` })).resolves.toEqual({ baseUrl: URL_OK });
        const row = op(h.calls[0], 'upsert')![1] as { key: string; value: Record<string, string> };
        expect(row.key).toBe('starCommsConfig');
        expect(Object.keys(row.value).sort()).toEqual(['apiKey', 'baseUrl']);
        expect(row.value.baseUrl).toBe(URL_OK);
        expect(row.value.apiKey).toMatch(/^enc:/);
        expect(decryptSecret(row.value.apiKey)).toBe(KEY);
        expect(JSON.stringify(h.calls)).not.toContain(KEY);
    });

    // THE BINDING PIN. Accepting an address on its own would let the saved key be sent to it.
    it('refuses a new address without the key, and writes nothing', async () => {
        await expect(updateStarCommsConfig({ baseUrl: 'https://evil.example.net' })).rejects.toThrow(/both are needed/);
        await expect(updateStarCommsConfig({ baseUrl: 'https://evil.example.net', apiKey: '   ' })).rejects.toThrow(/both are needed/);
        expect(h.calls).toEqual([]);
    });

    it('refuses a bad address, the wrong kind of Star Comms key, and a key that could break out of a header', async () => {
        await expect(updateStarCommsConfig({ baseUrl: 'http://shard.example.org', apiKey: KEY })).rejects.toThrow(/public https address/);
        await expect(updateStarCommsConfig({ baseUrl: URL_OK, apiKey: 'scsh_guild_token_123' })).rejects.toThrow(/starts with scok_/);
        await expect(updateStarCommsConfig({ baseUrl: URL_OK, apiKey: 'scsk_listener_key_123' })).rejects.toThrow(/starts with scok_/);
        for (const bad of ['scok_abc', 'not-a-key-at-all', 'scok_12345678\r\nX-Evil: 1', `scok_${'a'.repeat(501)}`]) {
            await expect(updateStarCommsConfig({ baseUrl: URL_OK, apiKey: bad })).rejects.toThrow(/does not look like/);
        }
        expect(h.calls).toEqual([]);
    });

    it('fails closed with no encryption key: nothing is stored in plain text', async () => {
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', '');
        await expect(updateStarCommsConfig({ baseUrl: URL_OK, apiKey: KEY })).rejects.toThrow(/SECRETS_ENCRYPTION_KEY/);
        expect(h.calls).toEqual([]);
    });

    it('reports a failed write', async () => {
        h.reply = () => ({ error: { message: 'down' } });
        await expect(updateStarCommsConfig({ baseUrl: URL_OK, apiKey: KEY })).rejects.toThrow('Failed to save the Star Comms settings');
        await expect(clearStarCommsConfig()).rejects.toThrow('Failed to remove the Star Comms settings');
    });

    it('removing deletes only its own row', async () => {
        await clearStarCommsConfig();
        expect(h.calls).toHaveLength(1);
        expect(h.calls[0]).toEqual({ table: 'settings', ops: [['delete'], ['eq', 'key', 'starCommsConfig']] });
    });
});

describe('reading', () => {
    it('decrypts what was saved', async () => {
        stored({ baseUrl: URL_OK, apiKey: encryptSecret(KEY) });
        await expect(readStarCommsConfig()).resolves.toEqual({ state: 'configured', source: 'settings', baseUrl: URL_OK, apiKey: KEY });
    });

    it('tells "not set up" apart from every way of failing to read it', async () => {
        await expect(readStarCommsConfig()).resolves.toEqual({ state: 'unconfigured' });

        h.reply = () => ({ data: null, error: { message: 'timeout' } });
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'read_failed' });

        stored({ baseUrl: URL_OK });
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'malformed', baseUrl: URL_OK });

        // Never written by us: a key that was never encrypted is not used.
        stored({ baseUrl: URL_OK, apiKey: KEY });
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'malformed' });
        stored({ baseUrl: URL_OK, apiKey: encryptSecret('not-an-owner-key') });
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'malformed' });

        // An address changed underneath us (a hand-edited row) is checked again on the way out.
        stored({ baseUrl: 'http://10.0.0.5', apiKey: encryptSecret(KEY) });
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'malformed', baseUrl: null });
    });

    // Boards poll, so an error line per read would bury everything else until an Admin fixes it.
    it('never offers ciphertext as the key, and does not log on every read: wrong encryption key, or none', async () => {
        const lines = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
        const errors = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        vi.stubEnv('LOG_LEVEL', 'debug');
        const cipher = encryptSecret(KEY);
        stored({ baseUrl: URL_OK, apiKey: cipher });
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'z'.repeat(64));
        await expect(readStarCommsConfig()).resolves.toEqual({ state: 'unreadable', source: 'settings', problem: 'decrypt_failed', baseUrl: URL_OK });
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', '');
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'decrypt_failed' });
        const logged = [...lines.mock.calls, ...errors.mock.calls].map(c => String(c[0])).join('');
        lines.mockRestore();
        errors.mockRestore();
        expect(logged).not.toMatch(/decrypt|SECRETS_ENCRYPTION_KEY/);
    });
});

describe('.env', () => {
    it('supplies both values and is used instead of the saved row', async () => {
        vi.stubEnv('STARCOMMS_BASE_URL', `${URL_OK}/`);
        vi.stubEnv('STARCOMMS_API_KEY', KEY);
        await expect(readStarCommsConfig()).resolves.toEqual({ state: 'configured', source: 'env', baseUrl: URL_OK, apiKey: KEY });
        expect(h.calls).toEqual([]);
    });

    // Mixing the two sources would send an operator's .env key to an address typed into the console.
    it('is never mixed with the saved row', async () => {
        stored({ baseUrl: 'https://other.example.net', apiKey: encryptSecret(KEY) });
        vi.stubEnv('STARCOMMS_API_KEY', KEY);
        await expect(readStarCommsConfig()).resolves.toEqual({ state: 'unreadable', source: 'env', problem: 'env_incomplete', baseUrl: null });
        vi.stubEnv('STARCOMMS_API_KEY', '');
        vi.stubEnv('STARCOMMS_BASE_URL', URL_OK);
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'env_incomplete' });
        expect(h.calls).toEqual([]);
    });

    it('is checked like a saved one, and blocks console changes', async () => {
        vi.stubEnv('STARCOMMS_BASE_URL', 'http://shard.example.org');
        vi.stubEnv('STARCOMMS_API_KEY', KEY);
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'env_invalid' });
        vi.stubEnv('STARCOMMS_BASE_URL', URL_OK);
        vi.stubEnv('STARCOMMS_API_KEY', 'nope');
        await expect(readStarCommsConfig()).resolves.toMatchObject({ state: 'unreadable', problem: 'env_invalid' });
        await expect(updateStarCommsConfig({ baseUrl: URL_OK, apiKey: KEY })).rejects.toThrow(/\.env/);
        vi.stubEnv('STARCOMMS_API_KEY', '');
        await expect(clearStarCommsConfig()).rejects.toThrow(/\.env/);
        expect(h.calls).toEqual([]);
    });
});

describe('the admin summary', () => {
    it('says that a key is saved and nothing else about it', async () => {
        stored({ baseUrl: URL_OK, apiKey: encryptSecret(KEY) });
        const summary = await getStarCommsConfigSummary(true);
        expect(summary).toEqual({ source: 'settings', baseUrl: URL_OK, hasKey: true, canEdit: true });
        expect(JSON.stringify(summary)).not.toMatch(/scok_|enc:|cdef/);
        await expect(getStarCommsConfigSummary(false)).resolves.toMatchObject({ canEdit: false });
    });

    it('covers not set up, broken, and .env-managed', async () => {
        await expect(getStarCommsConfigSummary(true)).resolves.toEqual({ source: 'none', baseUrl: null, hasKey: false, canEdit: true });
        stored({ baseUrl: URL_OK });
        await expect(getStarCommsConfigSummary(true)).resolves.toEqual({ source: 'settings', baseUrl: URL_OK, hasKey: false, problem: 'malformed', canEdit: true });
        vi.stubEnv('STARCOMMS_API_KEY', KEY);
        await expect(getStarCommsConfigSummary(true)).resolves.toMatchObject({ source: 'env', problem: 'env_incomplete', canEdit: false });
    });
});

describe('matching operators to members', () => {
    it('asks for two columns of live members, in bounded chunks, ignoring junk ids', async () => {
        const ids = Array.from({ length: 150 }, (_, i) => String(100000000000000000n + BigInt(i)));
        h.reply = (c) => ({ data: (op(c, 'in')![2] as string[]).slice(0, 1).map((d, i) => ({ id: h.calls.length * 10 + i, discord_id: d })) });
        const found = await findUserIdsByDiscordIds([...ids, ids[0], 'x),or(id.eq.1', '']);
        expect(h.calls.map(c => (op(c, 'in')![2] as string[]).length)).toEqual([100, 50]);
        for (const c of h.calls) {
            expect(op(c, 'select')).toEqual(['select', 'id, discord_id']);
            expect(op(c, 'is')).toEqual(['is', 'deleted_at', null]);
        }
        expect(JSON.stringify(h.calls)).not.toContain('or(id.eq');
        expect([...found]).toEqual([[ids[0], 10], [ids[100], 20]]);
    });

    it('asks nothing when there is nobody to match, and throws when it cannot tell', async () => {
        await expect(findUserIdsByDiscordIds([])).resolves.toEqual(new Map());
        expect(h.calls).toEqual([]);
        h.reply = () => ({ data: null, error: { message: 'down' } });
        await expect(findUserIdsByDiscordIds(['100000000000000000'])).rejects.toThrow(/Failed to match/);
        await expect(findDiscordIdForUser(7)).rejects.toThrow(/Failed to look up/);
        h.reply = () => ({ data: null, error: null });
        await expect(findUserIdsByDiscordIds(['100000000000000000'])).resolves.toEqual(new Map());
    });

    it('resolves only a live member with a real Discord id', async () => {
        h.reply = () => ({ data: { discord_id: '100000000000000001' } });
        await expect(findDiscordIdForUser(7)).resolves.toBe('100000000000000001');
        expect(h.calls[0].ops).toEqual([['select', 'discord_id'], ['eq', 'id', 7], ['is', 'deleted_at', null], ['maybeSingle']]);
        h.reply = () => ({ data: { discord_id: 'imported:42' } });
        await expect(findDiscordIdForUser(7)).resolves.toBeNull();
        h.reply = () => ({ data: null });
        await expect(findDiscordIdForUser(8)).resolves.toBeNull();
    });
});
