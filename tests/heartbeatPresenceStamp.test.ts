import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// user:heartbeat's requests per beat (16.0.6 perf, SUPABASE-VOLUME item 15)
// =============================================================================
// The presence write answers the row's avatar_refreshed_at, so a beat whose avatar was refreshed within 24 h reads nothing
// more: one request per beat, where it was three (the write, then the member read and the presence read of the lazy avatar
// refresh). A stale, absent or unreadable stamp refreshes as before, and a failed write still lets the refresh read the stamp
// itself. The REAL updateUserHeartbeat over a fake client that counts every request; the platform caches are stubbed (they
// are process-cached reads, counted by their own tests).

const h = vi.hoisted(() => {
    const state = {
        requests: [] as string[],
        presence: [{ avatar_refreshed_at: null as string | null }] as Array<{ avatar_refreshed_at: string | null }>,
        presenceWriteError: null as null | { code: string; message: string },
        member: { id: 5, organization_id: 'org-1', discord_id: '123456789012345678', avatar_url: 'https://cdn.discordapp.com/avatars/123456789012345678/old.png' } as Record<string, unknown> | null,
        discordCalls: 0,
    };
    function builder(table: string) {
        let op = 'select';
        let returning = false;
        const b: Record<string, unknown> = {};
        for (const m of ['eq', 'in', 'not', 'is', 'or', 'order', 'limit', 'gt', 'gte']) b[m] = () => b;
        b.select = () => { if (op === 'update') returning = true; return b; };
        b.update = () => { op = 'update'; return b; };
        const settle = (single: boolean) => {
            state.requests.push(`${op} ${table}${returning ? ' returning' : ''}`);
            if (table === 'user_presence' && op === 'update') {
                if (state.presenceWriteError) return { data: null, error: state.presenceWriteError };
                return { data: returning ? state.presence : null, error: null };
            }
            if (table === 'user_presence') return { data: single ? state.presence[0] ?? null : state.presence, error: null };
            if (table === 'users' && op === 'select') return { data: state.member, error: null };
            return { data: null, error: null };
        };
        b.maybeSingle = () => Promise.resolve(settle(true));
        b.single = () => Promise.resolve(settle(true));
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle(false)).then(onF, onR);
        return b;
    }
    return { state, fake: { from: (t: string) => builder(t) } };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.fake,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/platform', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/platform')>()),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getPlatformSettings: async () => ({}),
}));
vi.mock('../lib/db/tenantNotices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/tenantNotices')>()),
    getPlatformNoticesStamp: async () => null,
}));
vi.mock('../lib/discord.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord.js')>()),
    getDiscordUserById: async () => { h.state.discordCalls++; return { id: '123456789012345678', avatar: 'fresh', discriminator: '0' }; },
}));

const { updateUserHeartbeat } = await import('../lib/db/users');

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** Lets the fire-and-forget refresh finish before the requests are read. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    h.state.requests = [];
    h.state.presence = [{ avatar_refreshed_at: null }];
    h.state.presenceWriteError = null;
    h.state.member = { id: 5, organization_id: 'org-1', discord_id: '123456789012345678', avatar_url: 'https://cdn.discordapp.com/avatars/123456789012345678/old.png' };
    h.state.discordCalls = 0;
});

describe('user:heartbeat — one request per beat while the avatar is fresh', () => {
    it('a stamp under 24 h old: the presence write alone (was three: the write, the member read, the presence read)', async () => {
        h.state.presence = [{ avatar_refreshed_at: ago(2 * HOUR) }];
        await updateUserHeartbeat(5);
        await settle();
        expect(h.state.requests).toEqual(['update user_presence returning']);
        expect(h.state.discordCalls).toBe(0);
    });

    it('an all-day tab (a beat every ~4.5 min for 24 h): 320 requests, where it was 960', async () => {
        h.state.presence = [{ avatar_refreshed_at: ago(HOUR) }];
        const beats = Math.round((24 * 60) / 4.5);
        for (let i = 0; i < beats; i++) await updateUserHeartbeat(5);
        await settle();
        expect(h.state.requests).toHaveLength(beats);
        expect(beats * 3 - h.state.requests.length).toBe(2 * beats);
    });

    it('a stale stamp refreshes as before, with no second presence read: the member read, Discord, the avatar and the stamp', async () => {
        h.state.presence = [{ avatar_refreshed_at: ago(25 * HOUR) }];
        await updateUserHeartbeat(5);
        await settle();
        expect(h.state.requests).toEqual(['update user_presence returning', 'select users', 'update users', 'update user_presence']);
        expect(h.state.discordCalls).toBe(1);
    });

    it('no stamp, or no presence row, is stale', async () => {
        h.state.presence = [{ avatar_refreshed_at: null }];
        await updateUserHeartbeat(5);
        await settle();
        expect(h.state.discordCalls).toBe(1);
        h.state.presence = [];
        await updateUserHeartbeat(5);
        await settle();
        expect(h.state.discordCalls).toBe(2);
        expect(h.state.requests.filter((r) => r === 'select user_presence')).toEqual([]);
    });

    it('a member with no Discord id reads the member and stops, as before', async () => {
        h.state.presence = [{ avatar_refreshed_at: null }];
        h.state.member = { id: 5, organization_id: 'org-1', discord_id: null, avatar_url: null };
        await updateUserHeartbeat(5);
        await settle();
        expect(h.state.requests).toEqual(['update user_presence returning', 'select users']);
        expect(h.state.discordCalls).toBe(0);
    });

    it('a failed presence write tells nothing: the refresh reads the stamp itself, and a fresh one stops it', async () => {
        h.state.presenceWriteError = { code: 'PGRST000', message: 'down' };
        h.state.presence = [{ avatar_refreshed_at: ago(HOUR) }];
        const answer = await updateUserHeartbeat(5);
        await settle();
        expect(h.state.requests).toEqual(['update user_presence returning', 'select users', 'select user_presence']);
        expect(h.state.discordCalls).toBe(0);
        // The beat still answers.
        expect(Object.keys(answer).sort()).toEqual(['force_logout_timestamp', 'maintenance_stamp', 'platform_notices_stamp']);
    });

    it('a failed presence write and a stale stamp still refresh', async () => {
        h.state.presenceWriteError = { code: 'PGRST000', message: 'down' };
        h.state.presence = [{ avatar_refreshed_at: ago(25 * HOUR) }];
        await updateUserHeartbeat(5);
        await settle();
        expect(h.state.discordCalls).toBe(1);
    });
});
