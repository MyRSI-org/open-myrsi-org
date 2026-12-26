import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * Every Discord API call must be bounded by a timeout so a hung socket can't stall
 * a serialized guild/channel queue forever. A failed OAuth token exchange must
 * reflect only Discord's short enum code to the caller, never the free-form
 * error_description.
 */

vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: vi.fn(async (_org: string | undefined, key: string) => {
        if (key === 'DISCORD_CLIENT_ID') return 'client-id-123456';
        if (key === 'DISCORD_CLIENT_SECRET') return 'client-secret-value';
        if (key === 'DISCORD_BOT_TOKEN' && _org) return 'bot-token-value';
        return null;
    }),
}));

import { discordFetch, DISCORD_FETCH_TIMEOUT_MS, exchangeCodeForToken, sendDiscordDirectMessage } from '../lib/discord';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('discordFetch timeout', () => {
    it('passes an AbortSignal to fetch and aborts after DISCORD_FETCH_TIMEOUT_MS', async () => {
        vi.useFakeTimers();
        let receivedSignal: AbortSignal | undefined;
        vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
            receivedSignal = init?.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new Error('aborted by signal')));
            });
        });

        const p = discordFetch('https://discord.com/api/v10/test');
        const rejects = expect(p).rejects.toThrow(/abort/i); // attach handler before firing
        await vi.advanceTimersByTimeAsync(DISCORD_FETCH_TIMEOUT_MS + 50);
        await rejects;
        expect(receivedSignal).toBeInstanceOf(AbortSignal);
    });

    it('does not abort a fast request', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', async () => ({ ok: true, status: 200 } as Response));
        await expect(discordFetch('https://discord.com/api/v10/ok')).resolves.toMatchObject({ ok: true });
    });
});

describe('a private message is bounded the same way', () => {
    it('opening the channel and sending both carry the abort signal', async () => {
        const signals: Array<AbortSignal | undefined> = [];
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
            signals.push(init?.signal ?? undefined);
            return { ok: true, status: 200, json: async () => (String(url).endsWith('/users/@me/channels') ? { id: '900000000000000001' } : { id: '1' }) } as Response;
        });
        await expect(sendDiscordDirectMessage('org-1', '100000000000000001', null, { content: 'A notice' })).resolves.toEqual({ outcome: 'sent', channelId: '900000000000000001' });
        expect(signals).toHaveLength(2);
        for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
    });

    it('a send that hangs is aborted at DISCORD_FETCH_TIMEOUT_MS and reads unconfirmed (it may have landed), never sent', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
        }));
        const p = sendDiscordDirectMessage('org-1', '100000000000000001', '900000000000000001', { content: 'A notice' });
        await vi.advanceTimersByTimeAsync(DISCORD_FETCH_TIMEOUT_MS + 50);
        await expect(p).resolves.toEqual({ outcome: 'unconfirmed', channelId: '900000000000000001' });
    });
});

describe('opaque Discord OAuth error', () => {
    it('reflects only the OAuth enum code, never error_description', async () => {
        vi.stubGlobal('fetch', async () => ({
            ok: false,
            status: 400,
            json: async () => ({ error: 'invalid_grant', error_description: 'SUPER_SECRET_INTERNAL_DETAIL' }),
        } as Response));

        const err = await exchangeCodeForToken('code', 'https://x.example/cb', 'org-1').catch((e: unknown) => e);
        const msg = err instanceof Error ? err.message : String(err);
        expect(msg).toContain('invalid_grant');
        expect(msg).not.toContain('SUPER_SECRET_INTERNAL_DETAIL');
    });
});

describe('the body is read under the same bound', () => {
    it('the signal still aborts at DISCORD_FETCH_TIMEOUT_MS after the headers came back, so a stalled body is cut there', async () => {
        vi.useFakeTimers();
        let receivedSignal: AbortSignal | undefined;
        vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
            receivedSignal = init?.signal ?? undefined;
            // Headers now; a body that never ends unless the request's signal aborts it (as undici's does).
            const body = new ReadableStream<Uint8Array>({
                start(c) { init?.signal?.addEventListener('abort', () => c.error(new Error('aborted by signal'))); },
            });
            return new Response(body, { status: 200 });
        });
        const res = await discordFetch('https://discord.com/api/v10/slow-body');
        expect(res.status).toBe(200);
        const read = expect(res.text()).rejects.toThrow(/abort/i);
        await vi.advanceTimersByTimeAsync(DISCORD_FETCH_TIMEOUT_MS + 50);
        await read;
        expect(receivedSignal?.aborted).toBe(true);
    });
});
