// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// The tenant's Discord save (updateDiscordSettings without the portal's opt-in) judges a value against the stored one by
// shape and value: an id stored padded before the check is stored trimmed on the next save that sends it unchanged (an
// address takes digits alone), a legacy value that is no id still passes untouched (it never blocks another field), and a
// one-item list equal as a string to the stored id is judged as the change it is, never stored as a list.
const ID = '123456789012345678';
const OTHER = '234567890123456789';
const h = vi.hoisted(() => ({ writes: [] as Array<{ table: string; payload: unknown }>, stored: null as unknown }));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit']) b[m] = () => b;
        b.upsert = (payload: unknown) => { h.writes.push({ table, payload }); return b; };
        b.maybeSingle = async () => ({ data: h.stored === null ? null : { value: h.stored }, error: null });
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [{}], error: null }).then(res, rej);
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { updateDiscordSettings } = await import('../lib/db/system');
const written = () => (h.writes.at(-1)?.payload as { value: Record<string, unknown> }).value;

beforeEach(() => { h.writes = []; h.stored = null; });

describe("the tenant's Discord save keeps its ids clean", () => {
    it('an id stored padded before the check, saved unchanged: stored trimmed', async () => {
        h.stored = { intelChannelId: ` ${ID} `, eamChannelId: OTHER };
        await updateDiscordSettings({ intelChannelId: ` ${ID} `, eamChannelId: OTHER }, 'org');
        expect(written()).toMatchObject({ intelChannelId: ID, eamChannelId: OTHER });
    });

    it('a legacy value that is no id, saved unchanged: kept as it is, and the other field saves', async () => {
        h.stored = { intelChannelId: 'abc' };
        await updateDiscordSettings({ intelChannelId: 'abc', eamChannelId: OTHER }, 'org');
        expect(written()).toMatchObject({ intelChannelId: 'abc', eamChannelId: OTHER });
    });

    it('a one-item list equal to the stored id: refused as a changed value is, never stored as a list', async () => {
        h.stored = { intelChannelId: ID };
        await expect(updateDiscordSettings({ intelChannelId: [ID] }, 'org')).rejects.toThrow(/Invalid Discord ID/);
        expect(h.writes).toEqual([]);
    });

    it('a number equal as a string to the stored id: refused, never stored', async () => {
        h.stored = { intelChannelId: '12345' };
        await expect(updateDiscordSettings({ intelChannelId: 12345 }, 'org')).rejects.toThrow(/Invalid Discord ID/);
        expect(h.writes).toEqual([]);
    });
});

// The same shape and the same value is unchanged (stored trimmed where it is an id, a legacy value as it is), and a list or a
// number is the change it is.
describe("the 's Discord save keeps its ids clean", () => {
    const portal = (config: Record<string, unknown>) => updateDiscordSettings(config, 'org', { allowCredentials: true });

    it('a padded server id saved unchanged: stored trimmed', async () => {
        h.stored = { guildId: ` ${ID} ` };
        await portal({ guildId: ` ${ID} `, intelChannelId: OTHER });
        expect(written()).toMatchObject({ guildId: ID, intelChannelId: OTHER });
    });

    it('a one-item list equal to the stored id: refused, never stored', async () => {
        h.stored = { guildId: ID };
        await expect(portal({ guildId: [ID] })).rejects.toThrow(/Invalid Discord ID for the server/);
        expect(h.writes).toEqual([]);
    });

    it('a number equal as a string to the stored id: refused, never stored', async () => {
        h.stored = { clientId: '12345' };
        await expect(portal({ clientId: 12345 })).rejects.toThrow(/Invalid Discord ID for the application/);
        expect(h.writes).toEqual([]);
    });

    it('a legacy value that is no id, saved unchanged: passes through, and the other field saves', async () => {
        h.stored = { guildId: 'legacy' };
        await portal({ guildId: 'legacy', clientId: OTHER });
        expect(written()).toMatchObject({ guildId: 'legacy', clientId: OTHER });
    });

    it('a changed id that is no id: refused; a changed padded id: stored trimmed', async () => {
        h.stored = { guildId: ID };
        await expect(portal({ guildId: 'abc' })).rejects.toThrow(/Invalid Discord ID/);
        await portal({ guildId: ` ${OTHER} ` });
        expect(written()).toMatchObject({ guildId: OTHER });
    });
});
