// The encryption key was changed, so the keys saved before no longer open. They can still be entered again and taken out, and a change to
// another setting of the same service leaves them as they are.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>> }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: {
        from: () => {
            let key = '';
            const q: Record<string, unknown> = {
                select: () => q, eq: (c: string, v: string) => { if (c === 'key') key = v; return q; }, delete: () => q, is: () => q, neq: () => q, order: () => q, range: () => q, limit: () => q,
                maybeSingle: async () => ({ data: w.rows[key] ? { value: w.rows[key] } : null, error: null }),
                upsert: async (r: { key: string; value: Record<string, unknown> }) => { w.rows[r.key] = r.value; return { error: null }; },
                then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
            };
            return q;
        },
        rpc: async () => ({ data: true, error: null }),
    },
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
const { decryptSecret, encryptSecret } = await import('../lib/crypto');
const { updateDiscordSettings, updateRadioConfig, updateStarCommsConfig } = await import('../lib/db/system');

const ORG = 'an-org', OLD = 'the-old-encryption-key-of-this-test-0000', NEW = 'the-new-encryption-key-of-this-test-1111';
const underKey = <T>(key: string, work: () => T): T => { vi.stubEnv('SECRETS_ENCRYPTION_KEY', key); try { return work(); } finally { vi.stubEnv('SECRETS_ENCRYPTION_KEY', NEW); } };
let lost: Record<string, string>;
beforeEach(() => {
    lost = underKey(OLD, () => ({ bot: encryptSecret('old-bot'), client: encryptSecret('old-client'), key: encryptSecret('old-key'), secret: encryptSecret('old-secret'), star: encryptSecret('old-star') }));
    w.rows = {
        discordConfig: { clientId: '123456789012345678', clientSecret: lost.client, botToken: lost.bot, newRequestChannelId: '223456789012345678' },
        radioConfig: { url: 'wss://voice.example.org', apiKey: lost.key, apiSecret: lost.secret }, starCommsConfig: { baseUrl: 'https://comms.example.org', apiKey: lost.star },
    };
});
afterEach(() => { vi.unstubAllEnvs(); });

it('entered again: the new one is there, and the other one that does not open is as it was', async () => {
    await updateDiscordSettings({ botToken: 'new-bot' }, ORG, { allowCredentials: true });
    expect(decryptSecret(String(w.rows.discordConfig.botToken))).toBe('new-bot');
    expect(w.rows.discordConfig).toMatchObject({ clientId: '123456789012345678', clientSecret: lost.client });
    await updateRadioConfig({ apiKey: 'new-key', apiSecret: 'new-secret' }, ORG, { allowCredentials: true });
    expect([w.rows.radioConfig.apiKey, w.rows.radioConfig.apiSecret].map((v) => decryptSecret(String(v)))).toEqual(['new-key', 'new-secret']);
    await updateStarCommsConfig({ apiKey: 'new-star' }, ORG);
    expect(decryptSecret(String(w.rows.starCommsConfig.apiKey))).toBe('new-star');
});
it('taken out: none is left', async () => {
    await updateDiscordSettings({ clientId: '', clientSecret: '', botToken: '' }, ORG, { allowCredentials: true });
    await updateRadioConfig({ url: '', apiKey: '', apiSecret: '' }, ORG, { allowCredentials: true });
    await updateStarCommsConfig({ baseUrl: '', apiKey: '' }, ORG);
    const kept = JSON.stringify(w.rows);
    for (const v of Object.values(lost)) expect(kept).not.toContain(v);
});
it('another setting of the service: saved, and the keys come back with the old encryption key', async () => {
    await updateDiscordSettings({ newRequestChannelId: '323456789012345678' }, ORG);
    expect(w.rows.discordConfig).toMatchObject({ newRequestChannelId: '323456789012345678', botToken: lost.bot, clientSecret: lost.client });
    expect(underKey(OLD, () => decryptSecret(String(w.rows.discordConfig.botToken)))).toBe('old-bot');
});
