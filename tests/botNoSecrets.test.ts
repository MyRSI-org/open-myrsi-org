// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

process.env.APP_URL = 'https://lyra.myrsi.org';
import { BOT_APP, BOT_GUILD, BOT_MEMBER_DISCORD, BOT_ORG, BOT_TOKEN, botTestKey, commandBody, signedBody } from './helpers/discordInteraction';

// =============================================================================
// A full pass with the log turned all the way up: Turn on, every command, Claim, a failed finish whose fetch error holds the webhook's URL, Turn off, the panel. Real link.ts, commands.ts,
// reply.ts, discord.ts and route; every line the process wrote and every audit record is captured. None may hold the bot token, the interaction token, a raw body, or a Discord id; and what a
// screen reads holds neither the token nor the public key.
//
// Mutation-proved (mutate3.mjs): the finish's fixed-word wrapper removed; a log line given the interaction; the Discord id added to the audit record; the token added to the panel; botCall logging its error.
// =============================================================================

const BOT_SECRET = 'bot-token-that-must-never-be-logged';
const USER_WORDS = 'words-only-in-the-raw-body';
// vi.mock factories run first; this one must exist before them.
const { USER_WORDS_THROWN } = vi.hoisted(() => ({ USER_WORDS_THROWN: 'words-only-in-a-thrown-error' }));
const TARGET_DISCORD = '300000000000000099';

const h = vi.hoisted(() => ({
    secrets: {} as Record<string, string>,
    row: null as null | Record<string, unknown>,
    fetchThrowsOn: null as null | string,
    readThrows: false,
    selects: [] as string[],
    audits: [] as any[],
    patches: 0,
}));

const KEY = botTestKey();

vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => h.secrets[key] ?? null,
    readBotSecrets: async () => ({ botToken: h.secrets.DISCORD_BOT_TOKEN ?? null, guildId: h.secrets.DISCORD_GUILD_ID ?? null }),
}));
vi.mock('../lib/audit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/audit')>()),
    securityAudit: (r: unknown) => { h.audits.push(r); },
}));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const table = (name: string) => {
        const b: any = {};
        let patch: Record<string, unknown> | null = null;
        b.select = (cols: string) => { h.selects.push(`${name}: ${cols}`); return b; };
        b.eq = () => b;
        b.gt = () => b;
        b.order = () => b;
        b.limit = () => b;
        b.delete = () => b;
        b.update = (p: Record<string, unknown>) => { patch = p; return b; };
        b.upsert = (p: Record<string, unknown>) => { h.row = { enabled: false, state: 'connecting', keep_op_channels: false, updated_at: 't', ...h.row, ...p }; return Promise.resolve({ error: null }); };
        b.maybeSingle = async () => ({ data: name === 'comms_discord_links' ? h.row : null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => {
            // A read awaited whole is the route's list of links: every row's link columns.
            if (!patch) return resolve({ data: name === 'comms_discord_links' && h.row ? [{ ...h.row }] : [], error: null });
            if (h.row) Object.assign(h.row, patch);
            return resolve({ error: null });
        };
        return b;
    };
    return { ...actual, supabase: { from: table } };
});
// The door's stored claim (065) holds its own suite (tests/botInteractionClaims.test.ts): here every fresh id is a first claim.
vi.mock('../lib/commsBot/claims', () => ({ claimInteraction: async () => 'first' }));
vi.mock('../lib/commsBot/identity', () => ({
    resolveBotCaller: async () => {
        const member = { id: 5, name: 'Halloran', organizationId: BOT_ORG, discordId: BOT_MEMBER_DISCORD, permissions: ['request:accept', 'request:dispatch', 'comms:manage', 'user:toggle_duty'] };
        return { ok: true, ctx: { type: 'TENANT', organizationId: BOT_ORG }, member, viewer: member };
    },
}));
vi.mock('../api/services', () => ({
    dispatchBotAction: async () => ({ status: 200, body: { success: true, data: [{ targetUserId: 77, outcome: 'moved' }] } }),
    perUserActionLimiter: { check: () => ({ ok: true, retryAfter: 0 }) },
}));
vi.mock('../api/query', () => ({
    assertSubsetReadable: async () => {
        if (h.readThrows) throw new Error(`down: ${USER_WORDS_THROWN}`);
        return null;
    },
}));
vi.mock('../lib/db/requestCaution', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requestCaution')>()),
    readRequestClient: async () => null,
    readRiskVerdict: async () => undefined,
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    lastKnownMaintenanceSettings: () => ({}),
    listVoiceNets: async () => ({ nets: [{ key: 'k', carrier: 'livekit', room: 'radio-command', name: 'Command', url: null, discordChannelId: null }], startRoom: null, leadsUnitIds: [] }),
    getRequestsState: async () => ({ requests: [{ id: 'SR-A', serviceType: 'Medical', location: 'Yela', status: 'Submitted', assignedMembers: [], createdAt: new Date().toISOString() }], counts: {}, _meta: { cap: 200, saturated: false } }),
    getDutyReading: async () => ({ mode: 'shifts', onDutyCount: 2 }),
    dutyCapabilityWords: async () => ['Medic'],
    ledUnitIds: async () => [],
    findUserByDiscordId: async () => ({ id: 77, name: 'Chen', organizationId: BOT_ORG, departedAt: null }),
    netNameOfRoom: async () => 'Command',
    getOrgTenantUrl: async () => 'https://lyra.myrsi.org',
}));

const { default: handler, _resetInteractionRoute } = await import('../api/discordInteractions');
const { botTurnOffAction, botTurnOnAction } = await import('../api/actions/comms');
const { readBotPanel, _resetInteractionLinkCache } = await import('../lib/commsBot/link');
const { refreshLogLevel } = await import('../lib/log');

const lines: string[] = [];
let spyOut: { mockRestore(): void };
let spyErr: { mockRestore(): void };
const consoleSpies: Array<{ mockRestore(): void }> = [];
const priorLevel = process.env.LOG_LEVEL;

beforeAll(() => {
    spyOut = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
    spyErr = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
    // Vitest's own console never reaches the two writes above, and a console call is a log line in production.
    for (const method of ['debug', 'error', 'info', 'log', 'warn'] as const) {
        consoleSpies.push(vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); }));
    }
    process.env.LOG_LEVEL = 'debug';
    refreshLogLevel();
});

afterAll(() => {
    spyOut.mockRestore();
    spyErr.mockRestore();
    for (const spy of consoleSpies) spy.mockRestore();
    process.env.LOG_LEVEL = priorLevel;
    refreshLogLevel();
});

beforeEach(() => {
    _resetInteractionRoute();
    _resetInteractionLinkCache();
    h.secrets = { DISCORD_BOT_TOKEN: BOT_SECRET, DISCORD_GUILD_ID: BOT_GUILD };
    h.fetchThrowsOn = null;
    h.readThrows = false;
    h.selects = [];
    h.patches = 0;
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (h.fetchThrowsOn && u.includes(h.fetchThrowsOn)) throw new Error(`fetch failed: ${u} authorization: ${String((init?.headers as Record<string, string>)?.Authorization)}`);
        if (u.includes('/webhooks/')) { h.patches += 1; return new Response(null, { status: 200 }); }
        if (u.endsWith('/applications/@me')) return new Response(JSON.stringify({ id: BOT_APP, verify_key: KEY.publicKey, bot: { id: BOT_APP }, interactions_endpoint_url: null }), { status: 200 });
        if (u.includes('/members/')) return new Response(JSON.stringify({ roles: [] }), { status: 200 });
        if (u.endsWith('/roles')) return new Response(JSON.stringify([{ id: BOT_GUILD, permissions: '0' }]), { status: 200 });
        return new Response('[]', { status: 200 });
    });
});

async function send(over: Record<string, unknown>, finishes = 1) {
    const s = signedBody(KEY, JSON.stringify(commandBody(over)));
    const res: any = { statusCode: 0, status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; } };
    const before = h.patches;
    await handler({ params: { orgId: BOT_ORG }, headers: { ...s.headers }, body: s.raw, socket: {} } as never, res);
    if (finishes > 0) await vi.waitFor(() => expect(h.patches).toBe(before + finishes));
    return res;
}

describe('a full pass', () => {
    it('leaves no bot token, interaction token, raw body or Discord id in any log line or audit record', async () => {
        const read = await botTurnOnAction({ organizationId: BOT_ORG, userId: 5 });
        expect(read.enabled).toBe(true);

        await send({ data: { name: 'onduty', options: [{ name: 'role', value: USER_WORDS }] } });
        await send({ data: { name: 'offduty' } });
        await send({ data: { name: 'nets' } });
        await send({ data: { name: 'dispatch' } });
        await send({ data: { name: 'move', options: [{ name: 'member', value: TARGET_DISCORD }, { name: 'net', value: 'radio-command' }, { name: 'reason', value: USER_WORDS }] } });
        await send({ type: 3, data: { custom_id: 'claim:SR-A' } });
        await send({ type: 4, data: { name: 'onduty', options: [{ name: 'role', value: USER_WORDS, focused: true }] } }, 0);

        // A handler that throws: its error, and the interaction it was answering, stay out of the log.
        h.readThrows = true;
        await send({ data: { name: 'dispatch' } });
        h.readThrows = false;

        // A fetch error that holds the webhook's URL, and one that holds the token's header.
        h.fetchThrowsOn = '/webhooks/';
        await send({ data: { name: 'nets' } }, 0);
        await new Promise((r) => setTimeout(r, 30));
        h.fetchThrowsOn = '/applications/';
        await botTurnOffAction({ organizationId: BOT_ORG, userId: 5 });
        await expect(botTurnOnAction({ organizationId: BOT_ORG, userId: 5 })).rejects.toThrow();

        const all = [...lines, JSON.stringify(h.audits)].join('\n');
        expect(all, 'the capture itself saw the failed finish').toContain('a bot interaction could not finish');
        expect(all, 'and the thrown handler').toContain('a bot command failed');
        expect(all).not.toContain(BOT_SECRET);
        expect(all).not.toContain(BOT_TOKEN);
        expect(all).not.toContain('/webhooks/');
        expect(all).not.toContain(USER_WORDS);
        expect(all).not.toContain(BOT_MEMBER_DISCORD);
        expect(all).not.toContain(TARGET_DISCORD);
    });
});

describe('what a screen reads', () => {
    it('the panel and both answers hold no token and no public key', async () => {
        const answers = [
            await botTurnOnAction({ organizationId: BOT_ORG, userId: 5 }),
            await readBotPanel(BOT_ORG),
            await botTurnOffAction({ organizationId: BOT_ORG, userId: 5 }),
        ];
        const text = JSON.stringify(answers);
        expect(text).not.toContain(BOT_SECRET);
        expect(text).not.toContain(KEY.publicKey);
    });

    it('the panel holds only the fields the screen draws, so a new column cannot ride along', async () => {
        h.row = { ...h.row, public_key: KEY.publicKey, last_close_code: 4004, reconnects: 9, told_lost_at: 't', updated_by: 5 };
        const read = await readBotPanel(BOT_ORG);
        expect(Object.keys(read).sort()).toEqual(['checklist', 'configured', 'enabled', 'inviteHref', 'keepOpChannels', 'state', 'updatedAt']);
    });

    it('the panel does not even read the key: minimal columns, whatever the answer rebuilds', async () => {
        h.row = { ...h.row, enabled: false };
        h.selects = [];
        await readBotPanel(BOT_ORG);
        expect(h.selects.length).toBeGreaterThan(0);
        expect(h.selects.join(' ')).not.toContain('public_key');
    });
});

// The gateway worker, with the log all the way up. A /gateway/bot read that throws with the token's header in its words, a READY naming a
// resume host that is not Discord, a frame that is not JSON and quotes the token, a handler that throws and one that rejects with a member's
// Discord id, a supervisor whose application read throws with the token, a fatal close: none of it reaches a log line.
describe('a socket pass', () => {
    it('leaves no bot token, Discord id, frame or handler words in any log line', async () => {
        const { GatewaySocket } = await import('../lib/discordGateway/socket');
        const { createGatewaySupervisor } = await import('../lib/discordGateway/supervisor');
        const before = lines.length;
        type L = (ev: { data?: unknown; code?: number }) => void;
        const opened: Array<{ push(d: string): void; hangUp(code: number): void; sent: string[] }> = [];
        const openSocket = () => {
            const listeners: Record<string, L[]> = {};
            const ws = {
                readyState: 1,
                sent: [] as string[],
                send(d: string) { ws.sent.push(d); },
                close() { ws.readyState = 3; },
                addEventListener(t: string, fn: L) { (listeners[t] ??= []).push(fn); },
                push(d: string) { for (const fn of listeners.message ?? []) fn({ data: d }); },
                hangUp(code: number) { for (const fn of listeners.close ?? []) fn({ code }); },
            };
            opened.push(ws);
            return ws;
        };
        let fetches = 0;
        const gatewayFetch = async (_url: string, init?: { headers?: Record<string, string> }) => {
            fetches++;
            if (fetches === 1) throw new Error(`fetch failed authorization: ${init?.headers?.Authorization}`);
            return { ok: true, status: 200, json: async () => ({ url: 'wss://gateway.discord.gg', session_start_limit: { remaining: 900 } }) };
        };
        vi.useFakeTimers();
        try {
            const socket = new GatewaySocket({
                organizationId: BOT_ORG,
                guildId: BOT_GUILD,
                readToken: async () => BOT_SECRET,
                openSocket,
                fetch: gatewayFetch,
                random: () => 0.5,
                hooks: {
                    onDispatch: (e) => {
                        const who = String((e.data as { user_id?: unknown }).user_id);
                        if (e.name === 'VOICE_STATE_UPDATE') throw new Error(`member ${who} broke ${USER_WORDS}`);
                        return Promise.reject(new Error(`reaction by ${who}`));
                    },
                },
            });
            socket.start();
            await vi.advanceTimersByTimeAsync(1_000);
            expect(opened).toHaveLength(1);
            const ws = opened[0];
            ws.push(JSON.stringify({ op: 10, d: { heartbeat_interval: 41_250 } }));
            await vi.advanceTimersByTimeAsync(0);
            expect(ws.sent.join('')).toContain(BOT_SECRET); // the identify went, so the capture below is meaningful
            ws.push(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 's', resume_gateway_url: `wss://evil.example/${BOT_SECRET}` } }));
            ws.push(`{"op":0,"d":"${BOT_SECRET} ${TARGET_DISCORD}`);
            ws.push(`x${TARGET_DISCORD}`);
            ws.push(JSON.stringify({ op: 0, t: 'VOICE_STATE_UPDATE', s: 2, d: { guild_id: BOT_GUILD, user_id: TARGET_DISCORD } }));
            ws.push(JSON.stringify({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 3, d: { guild_id: BOT_GUILD, user_id: BOT_MEMBER_DISCORD } }));
            await vi.advanceTimersByTimeAsync(0);
            ws.hangUp(4004);
            expect(socket.status().stoppedFor).toBe('token_rejected');

            const supervisor = createGatewaySupervisor({
                holdLease: async () => true,
                releaseLease: async () => undefined,
                readSettings: async () => ({ settings: {}, fresh: true }),
                listLinks: async () => [{ organizationId: BOT_ORG, applicationId: BOT_APP, guildId: BOT_GUILD, state: 'live', lastHeartbeatAt: null, toldLostAt: null, updatedAt: new Date(0).toISOString() }],
                stampHeartbeats: async () => undefined,
                writeState: async () => undefined,
                enterFault: async () => false,
                markStale: async () => { throw new Error(`stale write failed for ${BOT_GUILD}`); },
                markUnseen: async () => { throw new Error(`unseen write failed for ${BOT_GUILD}`); },
                claimLinkLost: async () => false,
                notifyLinkLost: async () => undefined,
                readToken: async () => BOT_SECRET,
                readApplication: async (token) => { throw new Error(`GET /applications/@me with Bot ${token}`); },
                interactionsAddress: () => 'https://myrsi.org/api/discord/interactions/x',
                hooksFor: () => undefined,
                openSocket: () => { throw new Error(`cannot open with ${BOT_SECRET}`); },
                fetch: gatewayFetch,
                now: () => Date.now(),
                random: () => 0,
            });
            for (let i = 0; i < 3; i++) { await supervisor.tick(); await vi.advanceTimersByTimeAsync(60_000); }
            await supervisor.shutdown();
        } finally {
            vi.useRealTimers();
        }

        const captured = lines.slice(before).join('\n');
        expect(captured, 'the capture saw the socket').toContain('a gateway handler failed');
        expect(captured).toContain('a resume host that is not Discord was refused');
        expect(captured).toContain('Discord refused the bot');
        expect(captured).not.toContain(BOT_SECRET);
        expect(captured).not.toContain(TARGET_DISCORD);
        expect(captured).not.toContain(BOT_MEMBER_DISCORD);
        expect(captured).not.toContain(BOT_GUILD);
        expect(captured).not.toContain(USER_WORDS);
        expect(captured).not.toContain('evil.example');
    });
});

describe('a voice and reaction pass', () => {
    it('what the socket carries leaves no bot token, Discord id or message id in any log line', async () => {
        const { createVoiceTracker } = await import('../lib/discordGateway/voiceState');
        const { createReactionHandler } = await import('../lib/discordGateway/reactions');
        const before = lines.length;
        const CHANNEL = '400000000000000004';
        const MESSAGE = '500000000000000005';
        const BOT_USER = '600000000000000006';
        // Every dependency fails with words that quote what must never be logged.
        const leak = (what: string) => new Error(`${what} ${TARGET_DISCORD} ${BOT_MEMBER_DISCORD} ${CHANNEL} ${MESSAGE} Bot ${BOT_SECRET}`);
        vi.useFakeTimers();
        try {
            let bindingsRead = 0;
            const tracker = createVoiceTracker({
                readBindings: async () => { if (bindingsRead++ === 0) throw leak('bindings'); return new Map([[CHANNEL, 'net-1']]); },
                resolveMembers: async () => new Map(),
                writeRows: async () => { throw leak('write'); },
                clearRows: async () => { throw leak('clear'); },
            });
            const voice = tracker.hooks(BOT_ORG);
            await voice.onSession('fresh', BOT_USER);
            // A snapshot first: nothing of a session is written before one.
            await voice.onDispatch({ name: 'GUILD_CREATE', session: 'fresh', data: { id: BOT_GUILD, voice_states: [], members: [] } });
            await voice.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: BOT_GUILD, user_id: TARGET_DISCORD, channel_id: CHANNEL } });
            await vi.advanceTimersByTimeAsync(1_000);
            await voice.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: BOT_GUILD, user_id: BOT_MEMBER_DISCORD, channel_id: CHANNEL } });
            await vi.advanceTimersByTimeAsync(1_000);
            await voice.onDown('asked');

            const reactions = createReactionHandler({
                findHead: async () => { throw leak('head'); },
                acknowledge: async () => undefined,
                catchUpHeads: async () => { throw leak('heads'); },
                reactionPage: async () => ({ ok: false }),
                now: () => Date.now(),
            });
            const react = reactions.hooks(BOT_ORG);
            await react.onSession('fresh', BOT_USER);
            await reactions.settled(BOT_ORG);
            await react.onDispatch({ name: 'MESSAGE_REACTION_ADD', session: 'fresh', data: { guild_id: BOT_GUILD, channel_id: CHANNEL, message_id: MESSAGE, message_author_id: BOT_USER, user_id: TARGET_DISCORD, emoji: { id: null, name: '✅' } } });
        } finally {
            vi.useRealTimers();
        }

        const captured = lines.slice(before).join('\n');
        expect(captured, 'the capture saw the voice writes').toContain('who is in Discord voice could not be written');
        expect(captured).toContain('the bound Discord channels could not be read');
        expect(captured).toContain('the Discord voice rows could not be deleted');
        expect(captured).toContain('a reaction could not be counted');
        expect(captured).toContain('the reaction catch-up failed');
        for (const never of [BOT_SECRET, TARGET_DISCORD, BOT_MEMBER_DISCORD, BOT_USER, CHANNEL, MESSAGE, BOT_GUILD]) expect(captured).not.toContain(never);
    });
});
