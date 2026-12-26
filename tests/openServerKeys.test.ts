import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Keys in the server's own settings win over the saved ones, one by one, and work with nothing saved at all.
const h = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>>, reads: 0 }));
vi.mock('../lib/supabaseServer', () => {
    const from = () => {
        let fields: string[] = [];
        let keys: string[] = [];
        const rows = () => keys.filter((k) => h.rows[k]).map((k) => (fields.length ? Object.fromEntries(fields.map((f) => [f, h.rows[k][f] ?? null])) : { key: k, value: h.rows[k] }));
        const q = {
            select: (s: string) => { fields = [...s.matchAll(/(\w+):value->/g)].map((m) => m[1]); return q; },
            eq: (col: string, v: string) => { if (col === 'key') keys = [v]; return q; },
            in: (_c: string, v: string[]) => { keys = v; return q; },
            maybeSingle: async () => { h.reads += 1; return { data: rows()[0] ?? null, error: null }; },
            then: (ok: (v: unknown) => unknown) => { h.reads += 1; return Promise.resolve({ data: rows(), error: null }).then(ok); },
        };
        return q;
    };
    return { supabase: { from }, handleSupabaseError: () => undefined };
});

import { decryptSecret } from '../lib/crypto';
import { readCarrierConfig } from '../lib/carrierConfig';
import { SET_ON_SERVER, THE_ORG_ID, withServerKeys } from '../lib/installation';
import { getOrgSecret, getOrgSecrets, readBotSecrets } from '../lib/secrets';

const NAMES = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID', 'LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET',
    'STARCOMMS_BASE_URL', 'STARCOMMS_API_KEY', 'GEMINI_API_KEY'];
beforeEach(() => { h.rows = {}; h.reads = 0; for (const n of NAMES) vi.stubEnv(n, ''); });
afterEach(() => vi.unstubAllEnvs());

describe('keys from the server settings', () => {
    it('every key is answered from the server with none saved, and the database is not asked', async () => {
        for (const n of NAMES) vi.stubEnv(n, n === 'LIVEKIT_URL' ? 'wss://voice.example.org' : `server-${n}`);
        const got = await getOrgSecrets(THE_ORG_ID, NAMES);
        for (const n of NAMES) expect(got[n], n).toBe(process.env[n]);
        expect(await readBotSecrets(THE_ORG_ID)).toEqual({ botToken: 'server-DISCORD_BOT_TOKEN', guildId: 'server-DISCORD_GUILD_ID' });
        expect(await readCarrierConfig(THE_ORG_ID, 'livekit')).toMatchObject({ state: 'configured' });
        expect(h.reads).toBe(0);
    });

    it('a key set on the server wins; one that is not is read from the database', async () => {
        h.rows.discordConfig = { clientId: 'saved-id', clientSecret: 'saved-secret' };
        vi.stubEnv('DISCORD_CLIENT_SECRET', 'server-secret');
        expect(await getOrgSecrets(THE_ORG_ID, ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'])).toEqual({ DISCORD_CLIENT_ID: 'saved-id', DISCORD_CLIENT_SECRET: 'server-secret' });
    });

    it('Star Comms keys belong together: one on the server leaves the saved pair unread', async () => {
        h.rows.starCommsConfig = { baseUrl: 'https://saved.example.org', apiKey: 'saved' };
        vi.stubEnv('STARCOMMS_API_KEY', 'server');
        expect(await getOrgSecret(THE_ORG_ID, 'STARCOMMS_BASE_URL')).toBeNull();
    });

    it('with nothing set and nothing saved every key is null', async () => {
        expect(Object.values(await getOrgSecrets(THE_ORG_ID, NAMES)).every((v) => v === null)).toBe(true);
        expect(await readCarrierConfig(THE_ORG_ID, 'livekit')).toEqual({ state: 'unconfigured' });
    });

    it('a settings read for a screen says a secret is set and never what it is', () => {
        vi.stubEnv('DISCORD_BOT_TOKEN', 'server-token'); vi.stubEnv('DISCORD_CLIENT_ID', '42');
        const shown = withServerKeys('discordConfig', { guildId: '7' } as Record<string, unknown>, false);
        expect(shown).toEqual({ guildId: '7', clientId: '42', botToken: SET_ON_SERVER });
    });

    it('a secret 15.8 saved still opens with the same SECRETS_ENCRYPTION_KEY, and with it as the previous key', () => {
        // Written by 15.8's own lib/crypto.ts with this key.
        const saved = 'enc:W6Tiu0W9k2mHHTKhvBdvgA==:r8MCoTcTjzfodiGSypEIJA==:DdEeNby4vg5JUvo9dg==';
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'an-example-key-from-an-older-server');
        expect(decryptSecret(saved)).toBe('saved-by-15.8');
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'a-newer-example-key-of-this-server-x');
        vi.stubEnv('SECRETS_ENCRYPTION_KEY_PREVIOUS', 'an-example-key-from-an-older-server');
        expect(decryptSecret(saved)).toBe('saved-by-15.8');
    });
});
