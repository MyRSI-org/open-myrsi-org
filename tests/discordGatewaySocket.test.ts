// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// One org's gateway socket against a fake gateway and a fetch stub: nothing here reaches Discord or any network. The fake
// records every socket opened (its URL) and every frame sent; the test plays Discord's side frame by frame.
// =============================================================================

import { GatewaySocket, GATEWAY_INTENTS, HANDSHAKE_TIMEOUT_MS, IDENTIFY_FLOOR, isDiscordGatewayUrl, type GatewayDispatch, type GatewaySession, type WebSocketLike } from '../lib/discordGateway/socket';

const ORG = '11111111-1111-4111-8111-111111111111';
const GUILD = '200000000000000002';
const OTHER_GUILD = '200000000000000099';
const TOKEN = 'bot-token-that-must-never-be-held';

type Listener = (ev: { data?: unknown; code?: number }) => void;

class FakeWs implements WebSocketLike {
    readyState = 1;
    sent: Array<{ op: number; d: any }> = [];
    rawSent: string[] = [];
    closedWith: number | null = null;
    private listeners: Record<string, Listener[]> = {};
    constructor(public url: string) {}
    addEventListener(type: string, fn: Listener): void { (this.listeners[type] ??= []).push(fn); }
    send(data: string): void { this.rawSent.push(data); this.sent.push(JSON.parse(data)); }
    close(code?: number): void { this.closedWith = code ?? 1005; this.readyState = 3; }
    // Discord's side.
    push(payload: Record<string, unknown>): void { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(payload) }); }
    hangUp(code: number): void { this.readyState = 3; for (const fn of this.listeners.close ?? []) fn({ code }); }
    ops(op: number) { return this.sent.filter((f) => f.op === op); }
}

let sockets: FakeWs[];
let fetches: Array<{ url: string; auth: string | null }>;
let gatewayBot: { status: number; body: unknown };
let tokenReads: number;
let dispatches: GatewayDispatch[];
let sessions: GatewaySession[];
let botUsers: Array<string | null>;
let downs: number;

const openSocket = (url: string) => { const ws = new FakeWs(url); sockets.push(ws); return ws; };
const fetchStub = async (url: string, init?: { headers?: Record<string, string> }) => {
    fetches.push({ url, auth: init?.headers?.Authorization ?? null });
    return { ok: gatewayBot.status >= 200 && gatewayBot.status < 300, status: gatewayBot.status, json: async () => gatewayBot.body };
};

function make(opts: { hooks?: Partial<{ onDispatch: (e: GatewayDispatch) => unknown }>; random?: () => number } = {}) {
    const socket = new GatewaySocket({
        organizationId: ORG,
        guildId: GUILD,
        readToken: async () => { tokenReads++; return TOKEN; },
        hooks: {
            onDispatch: (e) => { dispatches.push(e); return opts.hooks?.onDispatch?.(e) as void; },
            onSession: (s, bot) => { sessions.push(s); botUsers.push(bot); },
            onDown: () => { downs++; },
        },
        openSocket,
        fetch: fetchStub,
        random: opts.random ?? (() => 0.5),
    });
    return socket;
}

const last = () => sockets[sockets.length - 1];
const flush = () => vi.advanceTimersByTimeAsync(0);

async function connectLive(socket: GatewaySocket, ready: Record<string, unknown> = {}) {
    socket.start();
    await flush();
    const ws = last();
    ws.push({ op: 10, d: { heartbeat_interval: 1000 } });
    await flush();
    ws.push({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess-1', resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg', user: { id: '100000000000000009', bot: true }, ...ready } });
    await flush();
    return ws;
}

beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    fetches = [];
    gatewayBot = { status: 200, body: { url: 'wss://gateway.discord.gg', session_start_limit: { total: 1000, remaining: 990, reset_after: 3_600_000, max_concurrency: 1 } } };
    tokenReads = 0;
    dispatches = [];
    sessions = [];
    botUsers = [];
    downs = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('identify and heartbeat', () => {
    it('reads the identify budget first, then identifies with exactly the three intents (1153), large_threshold 50, no compression', async () => {
        const socket = make();
        socket.start();
        await flush();
        expect(fetches).toEqual([{ url: 'https://discord.com/api/v10/gateway/bot', auth: `Bot ${TOKEN}` }]);
        expect(sockets).toHaveLength(1);
        expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        const [identify] = last().ops(2);
        expect(GATEWAY_INTENTS).toBe(1153);
        expect(identify.d).toMatchObject({ token: TOKEN, intents: 1153, large_threshold: 50, compress: false });
        expect(last().ops(6)).toHaveLength(0);
    });

    it('beats first at interval × jitter, then every interval, with the last sequence', async () => {
        const socket = make({ random: () => 0.25 });
        const ws = await connectLive(socket);
        ws.push({ op: 0, t: 'GUILD_CREATE', s: 7, d: { id: GUILD } });
        await vi.advanceTimersByTimeAsync(249);
        expect(ws.ops(1)).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(ws.ops(1)).toEqual([{ op: 1, d: 7 }]);
        ws.push({ op: 11 });
        await vi.advanceTimersByTimeAsync(1000);
        expect(ws.ops(1)).toHaveLength(2);
    });

    it('answers op 1 with a heartbeat at once', async () => {
        const ws = await connectLive(make());
        ws.push({ op: 1 });
        expect(ws.ops(1)).toHaveLength(1);
    });
});

describe('resume', () => {
    it('a missed ACK closes the socket and RESUMEs on the resume host with the session and the sequence, spending no identify', async () => {
        const socket = make();
        const ws = await connectLive(socket);
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 5, d: { guild_id: GUILD } });
        await vi.advanceTimersByTimeAsync(500); // first beat, never acknowledged
        expect(ws.ops(1)).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1000); // the next beat finds no ACK
        expect(ws.closedWith).toBe(4000);
        await vi.advanceTimersByTimeAsync(1000); // backoff 1 s
        expect(sockets).toHaveLength(2);
        expect(last().url).toBe('wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json');
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(last().ops(6)).toEqual([{ op: 6, d: { token: TOKEN, session_id: 'sess-1', seq: 5 } }]);
        expect(last().ops(2)).toHaveLength(0);
        expect(fetches).toHaveLength(1);
        last().push({ op: 0, t: 'RESUMED', s: 6, d: {} });
        await flush();
        expect(socket.status().phase).toBe('live');
        expect(sessions).toEqual(['fresh', 'resumed']);
        // The bot's own user id from READY rides both, so builder 2 can tell our messages from others'.
        expect(botUsers).toEqual(['100000000000000009', '100000000000000009']);
    });

    it('op 7 closes and resumes', async () => {
        const ws = await connectLive(make());
        ws.push({ op: 7 });
        expect(ws.closedWith).toBe(4000);
        await vi.advanceTimersByTimeAsync(1000);
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(last().ops(6)).toHaveLength(1);
    });

    it('op 9 not resumable: a fresh identify after 1 to 5 s, the budget read again first', async () => {
        const ws = await connectLive(make());
        ws.push({ op: 9, d: false });
        await vi.advanceTimersByTimeAsync(999);
        expect(sockets).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(sockets).toHaveLength(2);
        expect(fetches).toHaveLength(2);
        expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(last().ops(2)).toHaveLength(1);
        expect(last().ops(6)).toHaveLength(0);
    });

    it('op 9 resumable: resumes', async () => {
        const ws = await connectLive(make());
        ws.push({ op: 9, d: true });
        await vi.advanceTimersByTimeAsync(6_000);
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(last().ops(6)).toHaveLength(1);
    });

    it('a resume host that is not Discord\'s gateway is refused: the next connect identifies afresh through /gateway/bot', async () => {
        const ws = await connectLive(make(), { resume_gateway_url: 'wss://gateway.discord.gg.evil.example' });
        ws.push({ op: 7 });
        await vi.advanceTimersByTimeAsync(1000);
        expect(sockets.map((s) => s.url)).not.toContain('wss://gateway.discord.gg.evil.example/?v=10&encoding=json');
        expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(last().ops(2)).toHaveLength(1);
        expect(last().ops(6)).toHaveLength(0);
    });

    it('the host rule: wss on discord.gg only', () => {
        expect(isDiscordGatewayUrl('wss://gateway.discord.gg')).toBe(true);
        expect(isDiscordGatewayUrl('wss://gateway-us-east1-b.discord.gg')).toBe(true);
        for (const bad of ['ws://gateway.discord.gg', 'wss://discord.gg.evil.example', 'wss://evildiscord.gg', 'wss://user:pw@gateway.discord.gg', 'wss://gateway.discord.gg:8443', 'https://gateway.discord.gg', 42]) {
            expect(isDiscordGatewayUrl(bad), String(bad)).toBe(false);
        }
    });

    it('/gateway/bot naming another host is not dialled', async () => {
        gatewayBot.body = { url: 'wss://evil.example', session_start_limit: { remaining: 990 } };
        make().start();
        await flush();
        expect(sockets).toHaveLength(0);
    });

    it('backs off 1, 2, 4 ... to 60 s while Discord keeps hanging up', async () => {
        const socket = make();
        socket.start();
        await flush();
        const opensAt: number[] = [];
        const t0 = Date.now();
        for (let i = 0; i < 9; i++) {
            last().hangUp(1006);
            const before = sockets.length;
            while (sockets.length === before) await vi.advanceTimersByTimeAsync(500);
            opensAt.push(Date.now() - t0);
        }
        const gaps = opensAt.map((t, i) => t - (i === 0 ? 0 : opensAt[i - 1]));
        expect(gaps).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
        expect(socket.status().reconnects).toBe(9);
    });
});

describe('the sweep (Comms 2/2): a stuck handshake, the backoff\'s jitter, a replay marked', () => {
    it('a connection that never reaches READY (a half-open socket, no HELLO) is dropped after 30 s and dialled again', async () => {
        const socket = make();
        socket.start();
        await flush();
        expect(sockets).toHaveLength(1);
        expect(socket.status().phase).toBe('connecting');
        await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS - 1);
        expect(sockets[0].closedWith).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets[0].closedWith).toBe(4000);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(sockets).toHaveLength(2);
        // A live connection is never timed out.
        last().push({ op: 10, d: { heartbeat_interval: 60_000 } });
        last().push({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess-2', user: { id: '100000000000000009' } } });
        await flush();
        last().push({ op: 11 });
        await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS * 2);
        expect(socket.status().phase).toBe('live');
        expect(sockets).toHaveLength(2);
        socket.stop();
    });

    it('the backoff is jittered a quarter either way: 750 ms at the low end, 1,250 at the high', async () => {
        for (const [random, at] of [[0, 750], [0.999, 1_250]] as const) {
            sockets = [];
            const socket = make({ random: () => random });
            const ws = await connectLive(socket);
            ws.push({ op: 7 });
            await vi.advanceTimersByTimeAsync(at - 1);
            expect(sockets).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(sockets).toHaveLength(2);
            socket.stop();
        }
    });

    it('what a RESUME replays (before RESUMED) is marked replayed; what comes after it, or after a fresh READY, is not', async () => {
        const socket = make();
        const ws = await connectLive(socket);
        ws.push({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 2, d: { guild_id: GUILD } });
        ws.push({ op: 7 });
        await vi.advanceTimersByTimeAsync(1_000);
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(last().ops(6)).toHaveLength(1);
        last().push({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 3, d: { guild_id: GUILD } });
        last().push({ op: 0, t: 'RESUMED', s: 4, d: {} });
        last().push({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 5, d: { guild_id: GUILD } });
        await flush();
        expect(dispatches.map((d) => d.replayed === true)).toEqual([false, true, false]);
        socket.stop();
    });
});

describe('what stops for good', () => {
    for (const code of [4004, 4010, 4011, 4012, 4013, 4014]) {
        it(`a fatal close ${code} never retries and reads token_rejected`, async () => {
            const socket = make();
            const ws = await connectLive(socket);
            ws.hangUp(code);
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(sockets).toHaveLength(1);
            expect(socket.status()).toMatchObject({ phase: 'stopped', stoppedFor: 'token_rejected', lastCloseCode: code });
            expect(downs).toBe(1);
        });
    }

    it('a non-fatal close (4000) retries', async () => {
        const ws = await connectLive(make());
        ws.hangUp(4000);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sockets).toHaveLength(2);
    });

    it('/gateway/bot answering 401 is a rejected token: no socket, token_rejected', async () => {
        gatewayBot = { status: 401, body: {} };
        const socket = make();
        socket.start();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(sockets).toHaveLength(0);
        expect(fetches).toHaveLength(1);
        expect(socket.status()).toMatchObject({ phase: 'stopped', stoppedFor: 'token_rejected' });
    });

    it('a token the REST guard already rejected is not sent to /gateway/bot: token_rejected, no request', async () => {
        const guard = await import('../lib/discordRestGuard');
        // A REST call with the same token drew a 401 a moment ago.
        guard.noteDiscordAnswer('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bot ${TOKEN}` } }, new Response('{}', { status: 401 }));
        const socket = make();
        socket.start();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(fetches).toHaveLength(0);
        expect(sockets).toHaveLength(0);
        expect(socket.status()).toMatchObject({ phase: 'stopped', stoppedFor: 'token_rejected' });
    });

    it('/gateway/bot\'s 401 is told to the REST guard: the token is then refused on REST without a request', async () => {
        gatewayBot = { status: 401, body: {} };
        const socket = make();
        socket.start();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        const guard = await import('../lib/discordRestGuard');
        expect(guard.discordRestGuardState().rejectedTokens).toBe(1);
        const held = await guard.beforeDiscordCall('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bot ${TOKEN}` } });
        expect(held?.status).toBe(401);
    });

    it(`under ${IDENTIFY_FLOOR} identifies left the socket stops before identifying; at ${IDENTIFY_FLOOR} it goes on`, async () => {
        gatewayBot.body = { url: 'wss://gateway.discord.gg', session_start_limit: { remaining: IDENTIFY_FLOOR - 1, reset_after: 120_000 } };
        const low = make();
        low.start();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(sockets).toHaveLength(0);
        expect(low.status()).toMatchObject({ phase: 'stopped', stoppedFor: 'budget', budgetResetMs: 120_000 });

        gatewayBot.body = { url: 'wss://gateway.discord.gg', session_start_limit: { remaining: IDENTIFY_FLOOR, reset_after: 120_000 } };
        make().start();
        await flush();
        expect(sockets).toHaveLength(1);
    });

    it('the budget is read again before a re-identify, and a spent one stops it there', async () => {
        const socket = make();
        const ws = await connectLive(socket);
        gatewayBot.body = { url: 'wss://gateway.discord.gg', session_start_limit: { remaining: 3 } };
        ws.hangUp(4009); // session timed out: cannot resume
        await vi.advanceTimersByTimeAsync(60_000);
        expect(sockets).toHaveLength(1);
        expect(socket.status().stoppedFor).toBe('budget');
    });

    it('stop() closes with 1000, fires onDown once and never reconnects', async () => {
        const socket = make();
        const ws = await connectLive(socket);
        socket.stop();
        socket.stop();
        expect(ws.closedWith).toBe(1000);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(sockets).toHaveLength(1);
        expect(downs).toBe(1);
        expect(ws.ops(1)).toHaveLength(0);
    });
});

describe('the token', () => {
    it('is read at each identify and each resume, and no field of the socket ever holds it', async () => {
        const socket = make();
        const ws = await connectLive(socket);
        expect(tokenReads).toBe(2); // /gateway/bot, the identify
        ws.push({ op: 7 });
        await vi.advanceTimersByTimeAsync(1000);
        last().push({ op: 10, d: { heartbeat_interval: 1000 } });
        await flush();
        expect(tokenReads).toBe(3); // the resume
        const held = JSON.stringify(Object.entries(socket as unknown as Record<string, unknown>).filter(([, v]) => typeof v !== 'object' || v === null || Array.isArray(v)));
        expect(held).not.toContain(TOKEN);
        expect(JSON.stringify(socket.status())).not.toContain(TOKEN);
        // Only identify and resume frames carry it.
        for (const raw of sockets.flatMap((s) => s.rawSent)) {
            if (raw.includes(TOKEN)) expect([2, 6]).toContain(JSON.parse(raw).op);
        }
    });

    it('a token that cannot be read sends nothing and backs off', async () => {
        const socket = new GatewaySocket({ organizationId: ORG, guildId: GUILD, readToken: async () => null, openSocket, fetch: fetchStub, random: () => 0.5 });
        socket.start();
        await vi.advanceTimersByTimeAsync(3_500);
        expect(sockets).toHaveLength(0);
        expect(fetches).toHaveLength(0);
        expect(socket.status().phase).toBe('waiting');
    });
});

describe('what reaches a handler', () => {
    it('only the three events, only this guild, each with its session', async () => {
        const ws = await connectLive(make());
        ws.push({ op: 0, t: 'GUILD_CREATE', s: 2, d: { id: GUILD, voice_states: [] } });
        ws.push({ op: 0, t: 'GUILD_CREATE', s: 3, d: { id: OTHER_GUILD } });
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 4, d: { guild_id: OTHER_GUILD, user_id: '1' } });
        ws.push({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 5, d: { guild_id: GUILD, emoji: { name: 'x' } } });
        ws.push({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 6, d: { emoji: { name: 'dm' } } });
        ws.push({ op: 0, t: 'MESSAGE_CREATE', s: 7, d: { guild_id: GUILD } });
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 8, d: { guild_id: GUILD, user_id: '2' } });
        expect(dispatches.map((e) => [e.name, e.session])).toEqual([['GUILD_CREATE', 'fresh'], ['MESSAGE_REACTION_ADD', 'fresh'], ['VOICE_STATE_UPDATE', 'fresh']]);
    });

    it('a handler that throws, or rejects, takes neither the socket nor the process', async () => {
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        let n = 0;
        const ws = await connectLive(make({ hooks: { onDispatch: () => { n++; if (n === 1) throw new Error('boom'); return Promise.reject(new Error('async boom')); } } }));
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 2, d: { guild_id: GUILD } });
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 3, d: { guild_id: GUILD } });
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 4, d: { guild_id: GUILD } });
        await flush();
        vi.useRealTimers();
        await new Promise((r) => setTimeout(r, 20));
        process.off('unhandledRejection', unhandled);
        expect(dispatches).toHaveLength(3);
        expect(unhandled).not.toHaveBeenCalled();
        ws.push({ op: 1 });
        expect(ws.ops(1)).toHaveLength(1);
    });

    it('a frame that is not JSON is dropped and the socket carries on', async () => {
        const ws = await connectLive(make());
        (ws as unknown as { listeners: Record<string, Listener[]> }).listeners.message.forEach((fn) => fn({ data: '{not json' }));
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 9, d: { guild_id: GUILD } });
        expect(dispatches).toHaveLength(1);
    });
});
