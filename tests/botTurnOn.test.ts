// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

process.env.APP_URL = 'https://myrsi.org';

// =============================================================================
// Turn on, off, Check again and the panel: the real actions, the real lib/commsBot/link.ts and the real lib/discord.ts, with Discord a stubbed fetch and the row a small in-memory
// table, so the ORDER of what happens across the two is what is asserted. The row must be there before the PATCH, because Discord pings the address during it.
//
// Mutation-proved (mutate3.mjs): the PATCH moved above the row write; the foreign URL check dropped; the application-holder check dropped; enabled set before the commands land; the turn-off clearing
// a URL that is not ours; the checklist answering all false on a failed read; forgetInteractionLink dropped; the settings writer taking a spread payload; discordFetch's timeout dropped.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const APP = '100000000000000001';
const GUILD = '200000000000000002';
const BOT_USER = '100000000000000009';
const VERIFY = 'a'.repeat(64);
const SECRET_TOKEN = 'bot-token-that-must-never-be-seen';

const h = vi.hoisted(() => ({
    events: [] as string[],
    rows: new Map<string, Record<string, unknown>>(),
    voiceRows: 0,
    readError: null as null | { code: string },
    ownRowError: null as null | { code: string },
    upsertError: null as null | { code: string },
    secrets: {} as Record<string, string | null>,
    app: {} as Record<string, unknown> | null,
    appStatus: 200,
    patchStatus: 200,
    putStatus: 200,
    memberRoles: null as null | string[],
    roles: null as null | Array<{ id: string; permissions: string }>,
    fetches: [] as Array<{ url: string; method: string; body: unknown; signal: unknown; auth: string | null }>,
    fetchThrows: false,
    onPatch: null as null | (() => Promise<unknown>),
    onPatchAnswer: null as null | Promise<unknown>,
    audits: [] as any[],
    /** The list of links (the route's read of every row's link columns): how often it was read, a failure, and a gate holding its answer. */
    listReads: 0,
    listError: null as null | { code: string },
    listGate: null as null | Promise<void>,
    listSelects: [] as string[],
    /** Reads of one org's link row (a forget's re-read): how many, a failure of that read alone, and a gate holding its answer. */
    linkRowReads: 0,
    linkRowError: null as null | { code: string },
    linkRowGate: null as null | Promise<void>,
}));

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
    const links = () => {
        let mode: 'read' | 'update' | 'upsert' = 'read';
        let patch: Record<string, unknown> | null = null;
        const filters: Record<string, unknown> = {};
        let columns = '';
        let after = '';
        let limit = Infinity;
        const b: any = {};
        const matching = () => [...h.rows.values()].filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v));
        b.select = (cols: string) => { columns = cols; return b; };
        b.eq = (k: string, v: unknown) => { filters[k] = v; return b; };
        b.gt = (_k: string, v: string) => { after = v; return b; };
        b.order = () => b;
        b.limit = (n: number) => { limit = n; return b; };
        b.maybeSingle = async () => {
            if (mode === 'read' && columns.includes('public_key')) {
                // A link row read: its answer is the row as it stood when it was asked.
                h.linkRowReads++;
                const asked = h.linkRowError ? { data: null, error: h.linkRowError } : { data: matching()[0] ? { ...matching()[0] } : null, error: null };
                await (h.linkRowGate ?? Promise.resolve());
                return asked;
            }
            if (h.readError) return { data: null, error: h.readError };
            if (h.ownRowError && mode === 'read' && 'organization_id' in filters) return { data: null, error: h.ownRowError };
            if (mode === 'update') {
                const found = matching();
                for (const r of found) Object.assign(r, patch);
                h.events.push('row:update');
                return { data: found[0] ?? null, error: null };
            }
            return { data: matching()[0] ?? null, error: null };
        };
        b.update = (p: Record<string, unknown>) => { mode = 'update'; patch = p; return b; };
        b.upsert = (p: Record<string, unknown>) => {
            mode = 'upsert';
            if (h.upsertError) return Promise.resolve({ error: h.upsertError });
            const key = p.organization_id as string;
            h.rows.set(key, { enabled: false, state: 'connecting', keep_op_channels: false, updated_at: 't', ...h.rows.get(key), ...p });
            h.events.push('row:upsert');
            return Promise.resolve({ error: null });
        };
        // An UPDATE with no .select() runs when awaited; a read awaited whole is the list of links, taken when it is asked and answered once its gate opens.
        b.then = (resolve: (v: unknown) => unknown) => {
            if (mode === 'read') {
                h.listReads++;
                h.listSelects.push(columns);
                const answer = h.listError
                    ? { data: null, error: h.listError }
                    : { data: [...h.rows.keys()].sort().filter((id) => id > after).slice(0, limit).map((id) => ({ ...h.rows.get(id), organization_id: id })), error: null };
                return (h.listGate ?? Promise.resolve()).then(() => resolve(answer));
            }
            for (const r of matching()) Object.assign(r, patch);
            h.events.push(patch?.enabled === true ? 'row:enabled' : patch?.enabled === false ? 'row:disabled' : 'row:update');
            return resolve({ error: null });
        };
        return b;
    };
    const voice = () => ({
        delete: () => ({ eq: async (_k: string, v: string) => { if (v === ORG) { h.voiceRows = 0; h.events.push('voice:deleted'); } return { error: null }; } }),
    });
    return { ...actual, supabase: { from: (table: string) => (table === 'comms_discord_voice' ? voice() : links()) } };
});

const { botSettingsAction, botTurnOffAction, botTurnOnAction } = await import('../api/actions/comms');
const { BadRequest } = await import('../api/actions/badRequest');
const { forgetInteractionLink, interactionsAddress, readBotPanel, readInteractionLink, _resetInteractionLinkCache } = await import('../lib/commsBot/link');
const words = await import('../lib/commsBot/words');
const { BOT_COMMAND_SET, BOT_COMMANDS_REV } = await import('../lib/commsBot/commandSet');
const { cache } = await import('../lib/cache');
const { listGuildChannels, readBotGuildChecklist } = await import('../lib/discord');
const services = await import('../api/services');
const { setGatewayCloser, setGatewayLinksPoker } = await import('../lib/discordGateway/registry');
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');

const OURS = () => interactionsAddress(ORG) as string;
const payload = { organizationId: ORG, userId: 5 };
const on = () => botTurnOnAction(payload);
const off = () => botTurnOffAction(payload);
const discordCalls = (method?: string) => h.fetches.filter((f) => !method || f.method === method);

beforeEach(() => {
    h.events = [];
    h.rows = new Map();
    h.voiceRows = 2;
    h.readError = null;
    h.ownRowError = null;
    h.upsertError = null;
    h.secrets = { DISCORD_BOT_TOKEN: SECRET_TOKEN, DISCORD_GUILD_ID: GUILD };
    h.app = { id: APP, verify_key: VERIFY, bot: { id: BOT_USER }, interactions_endpoint_url: null };
    h.appStatus = 200;
    h.patchStatus = 200;
    h.putStatus = 200;
    h.memberRoles = ['700000000000000001'];
    h.roles = [{ id: GUILD, permissions: String((1n << 10n) | (1n << 11n)) }, { id: '700000000000000001', permissions: String(1n << 24n) }];
    h.fetches = [];
    h.fetchThrows = false;
    h.onPatch = null;
    h.onPatchAnswer = null;
    h.audits = [];
    h.listReads = 0;
    h.listError = null;
    h.listGate = null;
    h.listSelects = [];
    h.linkRowReads = 0;
    h.linkRowError = null;
    h.linkRowGate = null;
    _resetInteractionLinkCache();
    cache.invalidate(`discord_bot_checklist:${ORG}`);
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        h.fetches.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : null, signal: init?.signal, auth: (init?.headers as Record<string, string>)?.Authorization ?? null });
        h.events.push(`discord:${method} ${u.replace('https://discord.com/api/v10', '')}`);
        if (h.fetchThrows) throw new Error(`fetch failed: ${u}`);
        if (u.endsWith('/applications/@me') && method === 'GET') return new Response(JSON.stringify(h.app), { status: h.appStatus });
        if (u.endsWith('/applications/@me') && method === 'PATCH') {
            if (h.onPatch) h.onPatchAnswer = h.onPatch();
            if (h.patchStatus === 200 && h.app) h.app = { ...h.app, interactions_endpoint_url: (init?.body ? JSON.parse(String(init.body)) : {}).interactions_endpoint_url };
            return new Response('{}', { status: h.patchStatus });
        }
        if (u.includes('/commands')) return new Response('[]', { status: h.putStatus });
        if (u.includes('/members/')) return new Response(JSON.stringify(h.memberRoles ? { roles: h.memberRoles } : {}), { status: h.memberRoles ? 200 : 403 });
        if (u.endsWith('/roles')) return new Response(JSON.stringify(h.roles ?? {}), { status: h.roles ? 200 : 403 });
        return new Response('{}', { status: 404 });
    });
});

describe('the gate', () => {
    it('all three on admin:config:discord, no new permission', () => {
        for (const action of ['comms:bot_turn_on', 'comms:bot_turn_off', 'comms:bot_settings']) {
            expect(services.fullPermissionMap[action], action).toBe('admin:config:discord');
            expect(Object.hasOwn(services.actions, action), action).toBe(true);
            expect(services.CLIENT_DENIED_NAMESPACES.some((n) => action.startsWith(n)), action).toBe(true);
        }
    });

    it('none of the three is an action a Discord command can run', () => {
        for (const action of ['comms:bot_turn_on', 'comms:bot_turn_off', 'comms:bot_settings']) expect(services.BOT_ACTIONS).not.toContain(action);
    });

    it('the discord_bot subset: the page\'s permission, Client-refused, no module switch', () => {
        expect(SUBSET_REQUIRED_PERMISSION.discord_bot).toBe('admin:config:discord');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('discord_bot');
        expect(SUBSET_REQUIRED_FEATURE.discord_bot).toBeUndefined();
    });
});

describe('Turn on', () => {
    it('in order: Discord\'s word, the row, the URL, the commands, only then on', async () => {
        await on();
        expect(h.events).toEqual([
            'discord:GET /applications/@me',
            'row:upsert',
            'discord:PATCH /applications/@me',
            `discord:PUT /applications/${APP}/guilds/${GUILD}/commands`,
            'row:enabled',
            // The checklist the answer carries.
            'discord:GET /applications/@me',
            `discord:GET /guilds/${GUILD}/members/${BOT_USER}`,
            `discord:GET /guilds/${GUILD}/roles`,
        ]);
    });

    it('the row Discord\'s ping needs is there, not enabled, when the PATCH goes out', async () => {
        h.patchStatus = 500;
        await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
        expect(h.rows.get(ORG)).toMatchObject({ application_id: APP, public_key: VERIFY, guild_id: GUILD, enabled: false, updated_by: 5 });
    });

    it('asks Discord for this org\'s own address, and the commands on this guild only', async () => {
        await on();
        expect(discordCalls('PATCH')[0].body).toEqual({ interactions_endpoint_url: OURS() });
        expect(OURS().endsWith(`/api/discord/interactions/${ORG}`)).toBe(true);
        const put = discordCalls('PUT')[0];
        expect(put.url.endsWith(`/applications/${APP}/guilds/${GUILD}/commands`)).toBe(true);
        expect(put.body).toEqual(BOT_COMMAND_SET);
    });

    it('records on, the commands\' revision and who pressed it, and answers the checklist', async () => {
        const read = await on();
        expect(h.rows.get(ORG)).toMatchObject({ enabled: true, commands_rev: BOT_COMMANDS_REV, updated_by: 5, told_lost_at: null });
        expect(read).toMatchObject({ configured: true, enabled: true, pasteAddress: null });
        expect(read.checklist).toEqual({ send: true, react: false, connect: false, move: true, manageChannels: false });
    });

    it('the route stops answering from the old row at once', async () => {
        await expect(readInteractionLink(ORG)).resolves.toBeNull();
        await on();
        await expect(readInteractionLink(ORG)).resolves.toMatchObject({ enabled: true, applicationId: APP });
    });

    it('Discord\'s ping reads the row, not enabled, during the PATCH; and that read does not outlive the turn-on', async () => {
        h.onPatch = () => readInteractionLink(ORG);
        await on();
        await expect(h.onPatchAnswer).resolves.toMatchObject({ enabled: false, publicKey: VERIFY, applicationId: APP });
        await expect(readInteractionLink(ORG)).resolves.toMatchObject({ enabled: true });
    });

    it('a forget re-reads the row at once: the next delivery reads the new row, not the held list\'s old one for a minute, and one during the re-read waits for it', async () => {
        h.rows.set(ORG, { organization_id: ORG, enabled: false, application_id: APP, public_key: VERIFY, guild_id: GUILD, state: 'connecting', commands_rev: 0, told_lost_at: null, keep_op_channels: false, updated_at: 't' });
        await expect(readInteractionLink(ORG)).resolves.toMatchObject({ enabled: false });
        let open: () => void = () => undefined;
        h.linkRowGate = new Promise<void>((r) => { open = r; });
        h.rows.set(ORG, { ...h.rows.get(ORG)!, enabled: true });
        forgetInteractionLink(ORG);
        let settled = false;
        const during = readInteractionLink(ORG).then((v) => { settled = true; return v; });
        await new Promise((r) => setTimeout(r, 0));
        expect(settled, 'answered from the old list while the re-read was out').toBe(false);
        open();
        await expect(during).resolves.toMatchObject({ enabled: true });
        await expect(readInteractionLink(ORG)).resolves.toMatchObject({ enabled: true });
        expect([h.listReads, h.linkRowReads]).toEqual([1, 1]);
    });

    it('Discord\'s ping is answered from the new row though the list of linked orgs was read before the row existed', async () => {
        await expect(readInteractionLink(ORG)).resolves.toBeNull();
        h.onPatch = () => readInteractionLink(ORG);
        await on();
        await expect(h.onPatchAnswer).resolves.toMatchObject({ publicKey: VERIFY, applicationId: APP });
        expect(h.listReads).toBe(1);
    });

    it('a guild id that is not one is said as what it is (not "no bot"): it would go straight into Discord\'s path', async () => {
        h.secrets = { DISCORD_BOT_TOKEN: SECRET_TOKEN, DISCORD_GUILD_ID: '../x' };
        await expect(on()).rejects.toThrow(words.BOT_BAD_GUILD);
        expect(h.fetches).toEqual([]);
        expect(h.rows.size).toBe(0);
    });

    it('every call to Discord is bounded by a timeout, and carries the token only in its header', async () => {
        await on();
        expect(discordCalls().length).toBeGreaterThan(0);
        for (const call of discordCalls()) {
            expect(call.signal, call.url).toBeInstanceOf(AbortSignal);
            expect(call.url).not.toContain(SECRET_TOKEN);
            expect(JSON.stringify(call.body)).not.toContain(SECRET_TOKEN);
            expect(call.auth).toBe(`Bot ${SECRET_TOKEN}`);
        }
    });

    it('no token or no guild: words, nothing asked of Discord, nothing written', async () => {
        h.secrets = { DISCORD_BOT_TOKEN: null, DISCORD_GUILD_ID: GUILD };
        await expect(on()).rejects.toThrow(words.BOT_NO_BOT);
        h.secrets = { DISCORD_BOT_TOKEN: SECRET_TOKEN, DISCORD_GUILD_ID: null };
        await expect(on()).rejects.toThrow(words.BOT_NO_BOT);
        expect(h.fetches).toEqual([]);
        expect(h.rows.size).toBe(0);
    });

    it('a refusal is a BadRequest, words at a 400, and is audited as refused', async () => {
        h.secrets = {};
        await expect(on()).rejects.toBeInstanceOf(BadRequest);
        expect(h.audits.at(-1)).toMatchObject({ event: 'comms.bot.turn_on', outcome: 'refused', organizationId: ORG, actorUserId: 5 });
    });

    for (const [why, url] of [
        ['another address entirely', 'https://other.example.org/interactions'],
        ['another org on our own host', () => OURS().replace(ORG, OTHER_ORG)],
    ] as const) {
        it(`a URL that is not ours refuses before anything is written or changed: ${why}`, async () => {
            h.app = { ...h.app, interactions_endpoint_url: typeof url === 'function' ? url() : url };
            await expect(on()).rejects.toThrow('This Discord application answers somewhere else. Give this org a bot of its own.');
            expect(h.rows.size).toBe(0);
            expect(discordCalls('PATCH')).toEqual([]);
            expect(discordCalls('PUT')).toEqual([]);
        });
    }

    it('an application another org holds refuses, on or off: one application, one org', async () => {
        for (const enabled of [true, false]) {
            h.rows = new Map([[OTHER_ORG, { organization_id: OTHER_ORG, application_id: APP, enabled }]]);
            await expect(on()).rejects.toThrow(words.BOT_FOREIGN_APP);
            expect(h.rows.has(ORG)).toBe(false);
            expect(discordCalls('PATCH')).toEqual([]);
        }
    });

    it('two orgs racing: the UNIQUE on the application refuses in the same words', async () => {
        h.upsertError = { code: '23505' };
        await expect(on()).rejects.toThrow(words.BOT_FOREIGN_APP);
        expect(discordCalls('PATCH')).toEqual([]);
    });

    it('any other failed write is an error, not a refusal in words and not a turn-on, and its words are never the database\'s', async () => {
        h.upsertError = { code: '42501' };
        const failure = await on().catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(BadRequest);
        expect((failure as Error).message).toBe('The bot could not be saved or read. Try again in a moment.');
        expect(discordCalls('PATCH')).toEqual([]);
    });

    describe('a row that names another application or guild', () => {
        const OTHER_APP = '100000000000000777';
        const OTHER_KEY = 'b'.repeat(64);
        const OTHER_GUILD = '200000000000000888';
        const onWithTheFirst = () => h.rows.set(ORG, {
            organization_id: ORG, enabled: true, application_id: APP, public_key: VERIFY, guild_id: GUILD, state: 'live', commands_rev: BOT_COMMANDS_REV, told_lost_at: 'then', keep_op_channels: true, updated_at: 't',
        });
        const nowAnotherApp = () => { h.app = { id: OTHER_APP, verify_key: OTHER_KEY, bot: { id: BOT_USER }, interactions_endpoint_url: null }; };
        const nowAnotherGuild = () => { h.secrets = { DISCORD_BOT_TOKEN: SECRET_TOKEN, DISCORD_GUILD_ID: OTHER_GUILD }; };
        const reasOff = { enabled: false, state: 'connecting', commands_rev: 0, told_lost_at: null };

        for (const [what, arrange] of [['application', nowAnotherApp], ['guild', nowAnotherGuild]] as const) {
            it(`another ${what}, the commands refused: off, and never on with nothing landed`, async () => {
                onWithTheFirst();
                arrange();
                h.putStatus = 403;
                await expect(on()).rejects.toThrow(words.BOT_COMMANDS_REFUSED_OFF);
                expect(h.rows.get(ORG)).toMatchObject(reasOff);
            });

            it(`another ${what}, Discord silent on the commands: off`, async () => {
                onWithTheFirst();
                arrange();
                h.putStatus = 500;
                await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
                expect(h.rows.get(ORG)).toMatchObject(reasOff);
            });

            it(`another ${what}, the commands landing: on again, the setting kept`, async () => {
                onWithTheFirst();
                arrange();
                const read = await on();
                expect(read).toMatchObject({ enabled: true, keepOpChannels: true });
                expect(h.rows.get(ORG)).toMatchObject({ enabled: true, commands_rev: BOT_COMMANDS_REV });
            });
        }

        it('another guild on the same application: the old guild\'s commands come off once the new ones landed', async () => {
            onWithTheFirst();
            nowAnotherGuild();
            await on();
            const puts = discordCalls('PUT').map((c) => [c.url.replace(/^.*\/applications\//, ''), Array.isArray(c.body) ? c.body.length : null]);
            expect(puts).toEqual([[`${APP}/guilds/${OTHER_GUILD}/commands`, 5], [`${APP}/guilds/${GUILD}/commands`, 0]]);
        });

        it('another application: nothing is asked of the old guild (the token is the new application\'s)', async () => {
            onWithTheFirst();
            nowAnotherApp();
            await on();
            expect(discordCalls('PUT').map((c) => c.url)).toEqual([expect.stringContaining(`/applications/${OTHER_APP}/guilds/${GUILD}/commands`)]);
        });

        it('another application, Discord failing the URL: off, the new key in place for its PING', async () => {
            onWithTheFirst();
            nowAnotherApp();
            h.patchStatus = 500;
            await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
            expect(h.rows.get(ORG)).toMatchObject({ ...reasOff, application_id: OTHER_APP, public_key: OTHER_KEY });
        });

        it('another application, Discord refusing the URL: reads off, with the address to paste', async () => {
            onWithTheFirst();
            nowAnotherApp();
            h.patchStatus = 400;
            await expect(on()).resolves.toMatchObject({ enabled: false, pasteAddress: OURS() });
        });

        it('another application, the commands refused: the invite names the application the row now holds', async () => {
            onWithTheFirst();
            nowAnotherApp();
            h.putStatus = 403;
            await expect(on()).rejects.toThrow(words.BOT_COMMANDS_REFUSED_OFF);
            const href = (await readBotPanel(ORG)).inviteHref as string;
            expect(new URL(href).searchParams.get('client_id')).toBe(OTHER_APP);
        });

        it('the same application and guild, the commands refused: as it was, and the words name the Check again it still offers', async () => {
            onWithTheFirst();
            h.putStatus = 403;
            await expect(on()).rejects.toThrow(words.BOT_COMMANDS_REFUSED);
            expect(h.rows.get(ORG)).toMatchObject({ enabled: true, state: 'live', commands_rev: BOT_COMMANDS_REV, told_lost_at: 'then' });
        });

        it('a failed read of its own row writes nothing', async () => {
            onWithTheFirst();
            nowAnotherApp();
            h.ownRowError = { code: 'XX000' };
            await expect(on()).rejects.toThrow('The bot could not be saved or read.');
            expect(h.rows.get(ORG)).toMatchObject({ enabled: true, application_id: APP });
        });
    });

    it('a failed read of who holds the application is an error, never a pass', async () => {
        h.readError = { code: 'XX000' };
        await expect(on()).rejects.toThrow('The bot could not be saved or read.');
        expect(h.rows.size).toBe(0);
    });

    it('a refused token, in its own words; no answer, in others', async () => {
        h.appStatus = 401;
        await expect(on()).rejects.toThrow(words.BOT_TOKEN_REFUSED);
        // The same token again is refused without a request (tests/discordRestGuard.test.ts); a fresh guard for the rest.
        await expect(on()).rejects.toThrow(words.BOT_TOKEN_REFUSED);
        (await import('../lib/discordRestGuard'))._resetDiscordRestGuard();
        h.appStatus = 503;
        await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
        h.appStatus = 200;
        h.fetchThrows = true;
        await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
        expect(h.rows.size).toBe(0);
    });

    it('Discord refuses to set the address: the address to paste, the row left off, no commands', async () => {
        h.patchStatus = 400;
        const read = await on();
        expect(read.pasteAddress).toBe(OURS());
        expect(read.enabled).toBe(false);
        expect(h.rows.get(ORG)?.enabled).toBe(false);
        expect(discordCalls('PUT')).toEqual([]);
    });

    it('Discord would not take the commands: not on, and the words name the Turn on it offers', async () => {
        h.putStatus = 403;
        await expect(on()).rejects.toThrow(words.BOT_COMMANDS_REFUSED_OFF);
        expect(h.rows.get(ORG)?.enabled).toBe(false);
    });

    it('Check again is the same act: URL already ours, so no PATCH; the row stays one row; the commands again', async () => {
        await on();
        h.fetches = [];
        const read = await on();
        expect(discordCalls('PATCH')).toEqual([]);
        expect(discordCalls('PUT')).toHaveLength(1);
        expect(h.rows.size).toBe(1);
        expect(read.enabled).toBe(true);
    });

    it('after pasting the address by hand, Check again finishes the job', async () => {
        h.patchStatus = 400;
        await on();
        h.patchStatus = 200;
        h.app = { ...h.app, interactions_endpoint_url: OURS() };
        const read = await on();
        expect(read).toMatchObject({ enabled: true, pasteAddress: null });
    });

    it('a Check again while on does not turn it off when Discord refuses', async () => {
        await on();
        h.putStatus = 500;
        await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
        expect(h.rows.get(ORG)?.enabled).toBe(true);
    });

    it('a new bot on the same org: the row takes its application and key', async () => {
        await on();
        h.app = { id: '100000000000000055', verify_key: 'b'.repeat(64), bot: { id: BOT_USER }, interactions_endpoint_url: null };
        await on();
        expect(h.rows.get(ORG)).toMatchObject({ application_id: '100000000000000055', public_key: 'b'.repeat(64) });
    });

    it('a body from Discord that is not the shape changes nothing: its key would become this route\'s trust', async () => {
        h.app = { id: APP, verify_key: 'not-hex', bot: null, interactions_endpoint_url: null };
        await expect(on()).rejects.toThrow(words.BOT_DISCORD_SILENT);
        expect(h.rows.size).toBe(0);
    });

    it('one audit record, ids only', async () => {
        await on();
        const records = h.audits.filter((a) => a.event === 'comms.bot.turn_on');
        expect(records).toEqual([{ event: 'comms.bot.turn_on', outcome: 'allowed', organizationId: ORG, actorUserId: 5, action: 'comms:bot_turn_on' }]);
    });
});

describe('Turn off', () => {
    beforeEach(async () => {
        await on();
        h.events = [];
        h.fetches = [];
        // This process's gateway socket for the org (lib/discordGateway/registry.ts).
        setGatewayCloser((org) => { h.events.push(`socket:closed ${org}`); });
    });
    afterEach(() => { setGatewayCloser(null); });

    it("in order: off here first, this process's socket for the org, the voice rows, then Discord", async () => {
        const read = await off();
        expect(h.events.slice(0, 6)).toEqual([
            'row:disabled',
            `socket:closed ${ORG}`,
            'voice:deleted',
            'discord:GET /applications/@me',
            'discord:PATCH /applications/@me',
            `discord:PUT /applications/${APP}/guilds/${GUILD}/commands`,
        ]);
        expect(discordCalls('PUT')[0].body).toEqual([]);
        expect(discordCalls('PATCH')[0].body).toEqual({ interactions_endpoint_url: null });
        expect(h.voiceRows).toBe(0);
        expect(read).toMatchObject({ enabled: false, discordLeft: false });
    });

    it('stops the route at once', async () => {
        await expect(readInteractionLink(ORG)).resolves.toMatchObject({ enabled: true });
        await off();
        await expect(readInteractionLink(ORG)).resolves.toMatchObject({ enabled: false });
    });

    it('clears the URL only if it is ours', async () => {
        h.app = { ...h.app, interactions_endpoint_url: 'https://other.example.org/interactions' };
        await off();
        expect(discordCalls('PATCH')).toEqual([]);
        expect(discordCalls('PUT')).toHaveLength(1);
    });

    it('a token now for another application touches nothing of that application', async () => {
        h.app = { id: '100000000000000055', verify_key: VERIFY, bot: null, interactions_endpoint_url: OURS() };
        const read = await off();
        expect(discordCalls('PATCH')).toEqual([]);
        expect(discordCalls('PUT')).toEqual([]);
        expect(read).toMatchObject({ enabled: false, discordLeft: true });
    });

    it('Discord not answering: off here all the same, and the answer says Discord did not finish', async () => {
        h.fetchThrows = true;
        const read = await off();
        expect(h.rows.get(ORG)?.enabled).toBe(false);
        expect(read).toMatchObject({ enabled: false, discordLeft: true });
    });

    for (const [what, arrange] of [
        ['the commands stay', () => { h.putStatus = 500; }],
        ['the URL stays', () => { h.patchStatus = 500; }],
    ] as const) {
        it(`${what}: off here, and the answer says Discord did not finish`, async () => {
            arrange();
            await expect(off()).resolves.toMatchObject({ enabled: false, discordLeft: true });
        });
    }

    it('no token any more: off here, and says Discord did not finish', async () => {
        h.secrets = { DISCORD_GUILD_ID: GUILD };
        const read = await off();
        expect(h.fetches).toEqual([]);
        expect(read).toMatchObject({ enabled: false, configured: false, discordLeft: true });
    });

    it('with no row: nothing to do, and nothing asked of Discord', async () => {
        h.rows = new Map();
        const read = await off();
        expect(h.fetches).toEqual([]);
        expect(read).toMatchObject({ enabled: false, discordLeft: false });
    });
});

describe('Keep op channels', () => {
    it('writes that one column, whatever else the payload carries', async () => {
        await on();
        const before = { ...h.rows.get(ORG) };
        const read = await botSettingsAction({ ...payload, keepOpChannels: true, enabled: false, application_id: '1', public_key: 'x', state: 'live' } as never);
        expect(h.rows.get(ORG)).toEqual({ ...before, keep_op_channels: true, updated_by: 5, updated_at: expect.any(String) });
        expect(read.keepOpChannels).toBe(true);
    });

    for (const bad of ['true', 1, null, undefined]) {
        it(`refuses ${String(bad)}: a boolean or nothing`, async () => {
            await on();
            await expect(botSettingsAction({ ...payload, keepOpChannels: bad })).rejects.toBeInstanceOf(BadRequest);
        });
    }

    it('with no row, says to turn the bot on first', async () => {
        await expect(botSettingsAction({ ...payload, keepOpChannels: true })).rejects.toThrow(words.BOT_OFF_FIRST);
    });
});

describe('the gateway worker is told at once', () => {
    // The worker acts on a listing of the links for up to 5 minutes (lib/discordGateway/supervisor.ts LINK_RELIST_MS): every write
    // of a link row on this server pokes it, so its next tick lists afresh, as the per-minute listing did before.
    const pokes: string[] = [];
    beforeEach(() => {
        pokes.length = 0;
        setGatewayLinksPoker(() => { pokes.push(h.rows.get(ORG)?.enabled === true ? 'on' : 'off'); });
    });
    afterEach(() => { setGatewayLinksPoker(null); });

    it('Turn on: after the row is written, and again once it is on', async () => {
        await on();
        expect(pokes).toEqual(['off', 'on']);
    });

    it('Check again pokes as Turn on does', async () => {
        await on();
        pokes.length = 0;
        await on();
        expect(pokes).toEqual(['on', 'on']);
    });

    it('a refused Turn on that wrote no row tells it nothing', async () => {
        h.secrets = { DISCORD_GUILD_ID: GUILD };
        await on().catch(() => undefined);
        expect(pokes).toEqual([]);
    });

    it('Turn off: once the row is off', async () => {
        await on();
        pokes.length = 0;
        await off();
        expect(pokes).toEqual(['off']);
    });

    it('Keep op channels: after the row is written; with no row, nothing', async () => {
        await expect(botSettingsAction({ ...payload, keepOpChannels: true })).rejects.toThrow(words.BOT_OFF_FIRST);
        expect(pokes).toEqual([]);
        await on();
        pokes.length = 0;
        await botSettingsAction({ ...payload, keepOpChannels: true });
        expect(pokes).toEqual(['on']);
    });

    it('a poker that throws never fails the act', async () => {
        setGatewayLinksPoker(() => { throw new Error('the worker is gone'); });
        await expect(on()).resolves.toMatchObject({ enabled: true });
    });
});

describe('the panel (subset discord_bot)', () => {
    it('off, with no row: no Discord call and no invite', async () => {
        await expect(readBotPanel(ORG)).resolves.toEqual({ configured: true, enabled: false, state: null, keepOpChannels: false, updatedAt: null, checklist: null, inviteHref: null });
        expect(h.fetches).toEqual([]);
    });

    it('no token: not configured, whatever a row says', async () => {
        await on();
        h.secrets = {};
        await expect(readBotPanel(ORG)).resolves.toMatchObject({ configured: false, checklist: null });
    });

    it('a failed read of the row throws: the screen says so, never "off"', async () => {
        h.readError = { code: 'XX000' };
        await expect(readBotPanel(ORG)).rejects.toThrow('The bot could not be saved or read.');
    });

    it('a row that is off asks nothing of Discord: the panel opens without a call', async () => {
        await on();
        await off();
        h.fetches = [];
        await expect(readBotPanel(ORG)).resolves.toMatchObject({ enabled: false, checklist: null });
        expect(h.fetches).toEqual([]);
    });

    it('the invite names this application, this guild and every permission the bot needs and already uses', async () => {
        await on();
        const href = (await readBotPanel(ORG)).inviteHref as string;
        const url = new URL(href);
        expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
        expect(url.searchParams.get('client_id')).toBe(APP);
        expect(url.searchParams.get('guild_id')).toBe(GUILD);
        expect(url.searchParams.get('scope')).toBe('bot applications.commands');
        const bits = BigInt(url.searchParams.get('permissions') as string);
        // The five the checklist asks about, and the two a re-invite would otherwise take away from role sync and events.
        for (const bit of [11n, 6n, 20n, 24n, 4n, 28n, 33n, 10n, 14n]) expect((bits >> bit) & 1n, `bit ${bit}`).toBe(1n);
        // Never Administrator.
        expect((bits >> 3n) & 1n).toBe(0n);
    });

    it('the checklist is cached a minute, and Turn on reads it afresh', async () => {
        await on();
        h.fetches = [];
        await readBotPanel(ORG);
        expect(h.fetches).toEqual([]);
        await on();
        expect(discordCalls('GET').some((f) => f.url.includes('/members/'))).toBe(true);
    });

    it('a checklist that could not be read is null, never a row of no, and is not cached', async () => {
        h.memberRoles = null;
        await expect(on()).resolves.toMatchObject({ enabled: true, checklist: null });
        h.memberRoles = ['700000000000000001'];
        expect((await readBotPanel(ORG)).checklist).not.toBeNull();
    });
});

describe('the categories, for the Op category picker', () => {
    const RAW = [
        { id: '510000000000000002', name: 'Standing', type: 4, position: 2 },
        { id: '510000000000000001', name: 'Operations', type: 4, position: 1 },
        { id: '500000000000000001', name: 'ops', type: 0, position: 3 },
    ];
    const stub = () => vi.stubGlobal('fetch', async (url: unknown) => (String(url).endsWith('/channels') ? new Response(JSON.stringify(RAW), { status: 200 }) : new Response('{"name":"G"}', { status: 200 })));

    it('come back in the server\'s order, and a category is never a channel a post can go to', async () => {
        stub();
        const read = await listGuildChannels(ORG, { forceRefresh: true });
        expect(read.categories).toEqual([{ id: '510000000000000001', name: 'Operations' }, { id: '510000000000000002', name: 'Standing' }]);
        expect(read.channels.map((c) => c.id)).toEqual(['500000000000000001']);
    });

    it('stay on the admin\'s read: the Comms Plan editor\'s directory has no use for them', async () => {
        stub();
        const { operationActions } = await import('../api/actions/operations') as unknown as { operationActions: Record<string, (p: unknown) => Promise<Record<string, unknown>>> };
        expect(await operationActions['discord:list_channels_admin']({ organizationId: ORG, forceRefresh: true })).toHaveProperty('categories');
        expect(await operationActions['discord:list_guild_channels']({ organizationId: ORG, forceRefresh: true })).not.toHaveProperty('categories');
    });
});

describe('the checklist\'s arithmetic', () => {
    const read = () => readBotGuildChecklist('t', GUILD, BOT_USER);
    it('sums the roles the bot holds and @everyone\'s, and no one else\'s', async () => {
        h.memberRoles = ['700000000000000001'];
        h.roles = [
            { id: GUILD, permissions: String(1n << 11n) },
            { id: '700000000000000001', permissions: String(1n << 20n) },
            { id: '700000000000000002', permissions: String((1n << 24n) | (1n << 4n)) },
        ];
        await expect(read()).resolves.toEqual({ send: true, react: false, connect: true, move: false, manageChannels: false });
    });

    it('Administrator answers yes to all five', async () => {
        h.roles = [{ id: '700000000000000001', permissions: String(1n << 3n) }];
        await expect(read()).resolves.toEqual({ send: true, react: true, connect: true, move: true, manageChannels: true });
    });

    it('an id that is not a snowflake calls nobody', async () => {
        await expect(readBotGuildChecklist('t', '../x', BOT_USER)).resolves.toBeNull();
        expect(h.fetches).toEqual([]);
    });
});

describe('the address', () => {
    it('comes from the platform\'s domain or the named origin, never a request, and only ever https', () => {
        const priorOrigin = process.env.DISCORD_INTERACTIONS_ORIGIN;
        const priorBase = process.env.PLATFORM_BASE_DOMAIN;
        try {
            delete process.env.DISCORD_INTERACTIONS_ORIGIN;
            process.env.APP_URL = 'https://MyRSI.org';
            expect(interactionsAddress(ORG)).toBe(`https://myrsi.org/api/discord/interactions/${ORG}`);
            process.env.DISCORD_INTERACTIONS_ORIGIN = 'https://tunnel.example.org/';
            expect(interactionsAddress(ORG)).toBe(`https://tunnel.example.org/api/discord/interactions/${ORG}`);
            process.env.DISCORD_INTERACTIONS_ORIGIN = 'http://tunnel.example.org';
            expect(interactionsAddress(ORG)).toBeNull();
        } finally {
            if (priorOrigin === undefined) delete process.env.DISCORD_INTERACTIONS_ORIGIN; else process.env.DISCORD_INTERACTIONS_ORIGIN = priorOrigin;
            if (priorBase === undefined) delete process.env.PLATFORM_BASE_DOMAIN; else process.env.PLATFORM_BASE_DOMAIN = priorBase;
        }
    });

    it('no address to give: words, nothing written', async () => {
        const prior = process.env.DISCORD_INTERACTIONS_ORIGIN;
        process.env.DISCORD_INTERACTIONS_ORIGIN = 'http://plain.example.org';
        try {
            await expect(on()).rejects.toThrow(words.BOT_NO_ADDRESS);
            expect(h.rows.size).toBe(0);
        } finally {
            if (prior === undefined) delete process.env.DISCORD_INTERACTIONS_ORIGIN; else process.env.DISCORD_INTERACTIONS_ORIGIN = prior;
        }
    });
});

// Every delivery is answered from memory, the list of every row's link columns, read once a minute. A made-up id (or a deleted org's, whose application
// still points here) costs no read, so the bot door has nothing to count on Discord's shared address; and a linked org costs none either, so the time of
// an answer does not tell which orgs turned the bot on.
describe("the route's read of the link: from memory, the list of links", () => {
    const linkedRow = { organization_id: ORG, enabled: true, application_id: APP, public_key: VERIFY, guild_id: GUILD, state: 'live', commands_rev: 0, told_lost_at: null, keep_op_channels: false, updated_at: 't' };
    const madeUp = (i: number) => `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, '0')}`;
    const T0 = 1_800_000_000_000;
    const never = () => new Promise<void>(() => undefined);
    /** The answer if it came without waiting on anything, else 'waited'. */
    const atOnce = <T,>(p: Promise<T>) => Promise.race([p, new Promise<'waited'>((r) => setTimeout(() => r('waited'), 30))]);

    it('a linked org and 6,000 made-up ids are answered from one list read, with no row read, and only the link columns are read', async () => {
        h.rows.set(ORG, { ...linkedRow });
        await expect(readInteractionLink(ORG, T0)).resolves.toMatchObject({ enabled: true, applicationId: APP, publicKey: VERIFY, guildId: GUILD });
        for (let i = 0; i < 6_000; i++) await expect(readInteractionLink(madeUp(i), T0)).resolves.toBeNull();
        await expect(readInteractionLink(ORG, T0 + 1_000)).resolves.toMatchObject({ enabled: true });
        expect([h.listReads, h.linkRowReads]).toEqual([1, 0]);
        expect(h.listSelects).toEqual(['organization_id, enabled, application_id, public_key, guild_id']);
    });

    it('once the list is held, neither a linked org nor an unlinked one waits on the database: the first contact of each looks alike', async () => {
        h.rows.set(ORG, { ...linkedRow });
        await readInteractionLink(madeUp(0), T0);
        // From here every read the database could answer is held for good: an answer that waited on one never comes.
        h.listGate = never();
        h.linkRowGate = never();
        await expect(atOnce(readInteractionLink(ORG, T0 + 1_000))).resolves.toMatchObject({ applicationId: APP });
        await expect(atOnce(readInteractionLink(madeUp(1), T0 + 1_000))).resolves.toBeNull();
        // Past the minute both wait alike for the one read out. It never answers: after 1.5 s the held list answers both, and at once after that.
        const linkedLate = readInteractionLink(ORG, T0 + 61_000);
        const unlinkedLate = readInteractionLink(OTHER_ORG, T0 + 61_000);
        await expect(atOnce(linkedLate)).resolves.toBe('waited');
        await expect(atOnce(unlinkedLate)).resolves.toBe('waited');
        await expect(linkedLate).resolves.toMatchObject({ applicationId: APP });
        await expect(unlinkedLate).resolves.toBeNull();
        await expect(atOnce(readInteractionLink(madeUp(2), T0 + 62_000))).resolves.toBeNull();
        await expect(atOnce(readInteractionLink(ORG, T0 + 62_000))).resolves.toMatchObject({ applicationId: APP });
        expect([h.listReads, h.linkRowReads]).toEqual([2, 0]);
    });

    it('a cold process: the first deliveries, linked or not, wait for the one list read alike', async () => {
        h.rows.set(ORG, { ...linkedRow });
        let open: () => void = () => undefined;
        h.listGate = new Promise<void>((r) => { open = r; });
        const linked = readInteractionLink(ORG, T0);
        const unlinked = readInteractionLink(madeUp(1), T0);
        await expect(atOnce(linked)).resolves.toBe('waited');
        await expect(atOnce(unlinked)).resolves.toBe('waited');
        open();
        await expect(linked).resolves.toMatchObject({ applicationId: APP });
        await expect(unlinked).resolves.toBeNull();
        expect([h.listReads, h.linkRowReads]).toEqual([1, 0]);
    });

    it('a row written while the list was being read is answered from its forget\'s re-read, and the list that was out never answers it (a turn-on racing the list)', async () => {
        let open: () => void = () => undefined;
        h.listGate = new Promise<void>((r) => { open = r; });
        const pending = readInteractionLink(OTHER_ORG, T0);
        // The list is taken before the row exists; the turn-on writes the row and forgets while that list is still out.
        await new Promise((r) => setTimeout(r, 0));
        expect(h.listReads).toBe(1);
        h.rows.set(ORG, { ...linkedRow });
        forgetInteractionLink(ORG);
        open();
        await expect(pending).resolves.toBeNull();
        h.listGate = null;
        await expect(readInteractionLink(ORG, T0 + 1_000)).resolves.toMatchObject({ applicationId: APP });
        expect([h.listReads, h.linkRowReads]).toEqual([1, 1]);
    });

    it('a list read started after a forget answers that org again: the re-read is dropped', async () => {
        h.rows.set(ORG, { ...linkedRow, enabled: false });
        await readInteractionLink(ORG, T0);
        h.rows.set(ORG, { ...linkedRow });
        forgetInteractionLink(ORG);
        await expect(readInteractionLink(ORG, T0 + 1_000)).resolves.toMatchObject({ enabled: true });
        // Another process turns it off; this one answers it from the next list, which the first delivery past the minute waits for.
        h.rows.set(ORG, { ...linkedRow, enabled: false });
        await expect(readInteractionLink(ORG, T0 + 30_000)).resolves.toMatchObject({ enabled: true });
        await expect(readInteractionLink(ORG, T0 + 61_000)).resolves.toMatchObject({ enabled: false });
        expect([h.listReads, h.linkRowReads]).toEqual([2, 1]);
    });

    it('a re-read that failed is that org\'s 503 alone, never the old row; a list read started after it answers the org again', async () => {
        h.rows.set(ORG, { ...linkedRow });
        await readInteractionLink(ORG, T0);
        // Turn off writes the row and forgets; the re-read fails. The old list says on: it must not answer.
        h.rows.set(ORG, { ...linkedRow, enabled: false });
        h.linkRowError = { code: 'XX000' };
        forgetInteractionLink(ORG);
        await expect(readInteractionLink(ORG, T0 + 1_000)).rejects.toThrow();
        await expect(readInteractionLink(madeUp(1), T0 + 1_000)).resolves.toBeNull();
        expect(h.listReads).toBe(1);
        // It asks for a list at once, within the retry's 5 s.
        await expect(readInteractionLink(madeUp(2), T0 + 5_000)).resolves.toBeNull();
        await new Promise((r) => setTimeout(r, 0));
        expect(h.listReads).toBe(2);
        await expect(readInteractionLink(ORG, T0 + 5_001)).resolves.toMatchObject({ enabled: false });
    });

    it('the list is read again after a minute: a row another process wrote is answered from then on, the first delivery past it waiting for the read', async () => {
        await expect(readInteractionLink(ORG, T0)).resolves.toBeNull();
        h.rows.set(ORG, { ...linkedRow });
        await expect(readInteractionLink(ORG, T0 + 30_000)).resolves.toBeNull();
        expect(h.listReads).toBe(1);
        await expect(readInteractionLink(ORG, T0 + 61_000)).resolves.toMatchObject({ applicationId: APP });
        expect(h.listReads).toBe(2);
    });

    it("after a quiet spell a row another process wrote is never answered from the old list: turned off, or moved to a new application", async () => {
        h.rows.set(ORG, { ...linkedRow });
        await expect(readInteractionLink(ORG, T0)).resolves.toMatchObject({ enabled: true });
        h.rows.set(ORG, { ...linkedRow, enabled: false });
        await expect(readInteractionLink(ORG, T0 + 240_000)).resolves.toMatchObject({ enabled: false });
        await expect(readInteractionLink(ORG, T0 + 240_005)).resolves.toMatchObject({ enabled: false });
        h.rows.set(ORG, { ...linkedRow, application_id: '111000000000009999', public_key: 'b'.repeat(64) });
        await expect(readInteractionLink(ORG, T0 + 539_000)).resolves.toMatchObject({ applicationId: '111000000000009999', publicKey: 'b'.repeat(64) });
        expect(h.listReads).toBe(3);
    });

    it('while deliveries keep coming none waits: past 45 s the next list is read behind the answer, and it answers past the minute', async () => {
        h.rows.set(ORG, { ...linkedRow });
        await readInteractionLink(ORG, T0);
        h.rows.set(ORG, { ...linkedRow, enabled: false });
        let open: () => void = () => undefined;
        h.listGate = new Promise<void>((r) => { open = r; });
        await expect(atOnce(readInteractionLink(ORG, T0 + 44_000))).resolves.toMatchObject({ enabled: true });
        expect(h.listReads).toBe(1);
        await expect(atOnce(readInteractionLink(madeUp(1), T0 + 46_000))).resolves.toBeNull();
        expect(h.listReads).toBe(2);
        await expect(atOnce(readInteractionLink(ORG, T0 + 50_000))).resolves.toMatchObject({ enabled: true });
        expect(h.listReads).toBe(2);
        open();
        await new Promise((r) => setTimeout(r, 0));
        await expect(atOnce(readInteractionLink(ORG, T0 + 61_000))).resolves.toMatchObject({ enabled: false });
        expect(h.listReads).toBe(2);
    });

    it('a failed read, and only a failed read, answers from the last list past the minute: at once, tried again every 5 s, the next good read answered again', async () => {
        h.rows.set(ORG, { ...linkedRow });
        await readInteractionLink(ORG, T0);
        h.rows.set(ORG, { ...linkedRow, enabled: false });
        h.listError = { code: 'XX000' };
        // The first delivery past the minute waits for the read; it fails, so the last list answers it.
        await expect(readInteractionLink(ORG, T0 + 61_000)).resolves.toMatchObject({ enabled: true });
        expect(h.listReads).toBe(2);
        h.listGate = never();
        await expect(atOnce(readInteractionLink(ORG, T0 + 63_000))).resolves.toMatchObject({ enabled: true });
        expect(h.listReads).toBe(2);
        h.listGate = null;
        h.listError = null;
        await expect(atOnce(readInteractionLink(ORG, T0 + 66_000))).resolves.toMatchObject({ enabled: true });
        expect(h.listReads).toBe(3);
        await new Promise((r) => setTimeout(r, 0));
        // That read was good: the next delivery past the minute waits again rather than answer an old list.
        await expect(readInteractionLink(ORG, T0 + 66_001)).resolves.toMatchObject({ enabled: false });
        h.rows.set(ORG, { ...linkedRow });
        await expect(readInteractionLink(ORG, T0 + 127_000)).resolves.toMatchObject({ enabled: true });
        expect(h.listReads).toBe(4);
    });

    it('a list that could not be read is the route\'s 503 (a throw), never "no link", and is tried again at most every 5 s whatever the traffic', async () => {
        h.listError = { code: 'XX000' };
        await expect(readInteractionLink(madeUp(1), T0)).rejects.toThrow();
        await expect(readInteractionLink(madeUp(2), T0 + 1_000)).rejects.toThrow();
        await expect(readInteractionLink(madeUp(3), T0 + 4_999)).rejects.toThrow();
        expect(h.listReads).toBe(1);
        await expect(readInteractionLink(madeUp(4), T0 + 5_000)).rejects.toThrow();
        expect(h.listReads).toBe(2);
    });

    it('a failed read keeps the last list for five minutes, then throws', async () => {
        h.rows.set(ORG, { ...linkedRow });
        await expect(readInteractionLink(madeUp(1), T0)).resolves.toBeNull();
        h.listError = { code: 'XX000' };
        await expect(readInteractionLink(madeUp(2), T0 + 61_000)).resolves.toBeNull();
        await new Promise((r) => setTimeout(r, 0));
        await expect(readInteractionLink(ORG, T0 + 299_000)).resolves.toMatchObject({ applicationId: APP });
        await expect(readInteractionLink(madeUp(3), T0 + 300_000)).rejects.toThrow();
    });

    it('pages the list by key, 1,000 rows a page, and finds an org past the first page', async () => {
        const ids = Array.from({ length: 2_500 }, (_, i) => `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, '0')}`);
        for (const id of ids) h.rows.set(id, { ...linkedRow, organization_id: id });
        await expect(readInteractionLink(ids[2_499], T0)).resolves.toMatchObject({ applicationId: APP });
        expect(h.listReads).toBe(3);
        await expect(readInteractionLink(madeUp(1), T0)).resolves.toBeNull();
    });
});
