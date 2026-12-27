import { describe, it, expect, vi, beforeEach } from 'vitest';

// One corrupt config blob never breaks an unrelated secret. getOrgSecret decrypts only the field asked for, each on
// its own: a corrupt value is that field unread (null), logged without its value; every other field resolves. crypto
// is real (tests/setup.ts sets SECRETS_ENCRYPTION_KEY).

const h = vi.hoisted(() => ({
    rows: [] as Array<{ key: string; value: unknown }>,
    warn: vi.fn(),
}));

vi.mock('../lib/db/common', async () => {
    const { withJsonPathItems } = await import('./helpers/fakePostgrest');
    let cols = '';
    const builder: Record<string, unknown> = {};
    builder.select = (c: string) => { cols = c; return builder; };
    builder.eq = () => builder;
    // The rows of the keys asked for, each answering the select's JSON paths as PostgREST does.
    builder.in = (_col: string, keys: string[]) => Promise.resolve({ data: h.rows.filter((r) => keys.includes(r.key)).map((r) => withJsonPathItems(r, cols)), error: null });
    return { supabase: { from: () => builder } };
});
vi.mock('../lib/log.js', () => {
    const logger: Record<string, unknown> = { warn: h.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() };
    logger.child = () => logger;
    return { log: logger };
});

import { getOrgSecret } from '../lib/secrets';
import { encryptSecret } from '../lib/crypto';

// A value carrying the encrypted prefix whose payload is not a real ciphertext (a truncated or hand-edited blob).
const CORRUPT = 'enc:AAAAAAAAAAAAAAAAAAAAAA==:BBBBBBBBBBBBBBBBBBBBBB==:Q09SUlVQVA==';

beforeEach(() => {
    h.rows = [];
    h.warn.mockClear();
});

describe('getOrgSecret isolates each field', () => {
    it('a corrupt radio blob leaves the Discord login readable', async () => {
        h.rows = [
            { key: 'discordConfig', value: { clientId: 'cid-1', clientSecret: encryptSecret('discord-secret'), botToken: encryptSecret('bot-token') } },
            { key: 'radioConfig', value: { apiKey: CORRUPT, apiSecret: CORRUPT, url: 'wss://lk.example.org' } },
        ];
        expect(await getOrgSecret('org-1', 'DISCORD_CLIENT_SECRET')).toBe('discord-secret');
        expect(await getOrgSecret('org-1', 'DISCORD_CLIENT_ID')).toBe('cid-1');
        expect(await getOrgSecret('org-1', 'DISCORD_BOT_TOKEN')).toBe('bot-token');
        expect(await getOrgSecret('org-1', 'LIVEKIT_URL')).toBe('wss://lk.example.org');
    });

    it('the corrupt field itself is unread (null) and logged without its value; a key in the server settings is used instead', async () => {
        h.rows = [{ key: 'radioConfig', value: { apiKey: CORRUPT, url: 'wss://lk.example.org' } }];
        expect(await getOrgSecret('org-1', 'LIVEKIT_API_KEY')).toBeNull();
        expect(h.warn).toHaveBeenCalledTimes(1);
        const logged = JSON.stringify(h.warn.mock.calls[0]);
        expect(logged).toContain('radioConfig.apiKey');
        expect(logged).not.toContain(CORRUPT);
        expect(logged).not.toContain('Q09SUlVQVA');
        process.env.LIVEKIT_API_KEY = 'SERVER-KEY';
        try {
            expect(await getOrgSecret('org-1', 'LIVEKIT_API_KEY')).toBe('SERVER-KEY');
        } finally {
            delete process.env.LIVEKIT_API_KEY;
        }
    });

    it('a corrupt field in the SAME blob leaves its sibling fields readable', async () => {
        h.rows = [{ key: 'discordConfig', value: { clientId: 'cid-2', clientSecret: CORRUPT, botToken: encryptSecret('bot-2') } }];
        expect(await getOrgSecret('org-1', 'DISCORD_CLIENT_SECRET')).toBeNull();
        expect(await getOrgSecret('org-1', 'DISCORD_BOT_TOKEN')).toBe('bot-2');
        expect(await getOrgSecret('org-1', 'DISCORD_CLIENT_ID')).toBe('cid-2');
    });
});
