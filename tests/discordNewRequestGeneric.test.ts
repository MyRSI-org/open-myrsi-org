import { describe, it, expect, beforeEach, vi } from 'vitest';
import { withJsonPathItems } from './helpers/fakePostgrest';

// =============================================================================
// The Discord "new request" embed is GENERIC with a deep link (v16 egress rule)
// =============================================================================
// notifyDiscordNewRequest (api/actions/requests.ts) used to post the client's
// name, the location, the threat level and the full description to a channel on
// nothing but a channel id — client-typed text leaving the platform. Canon 3d
// says the quote is verbatim and never edited; the egress rule says it never
// leaves. These execute request:create / request:create_adhoc against a barrel
// mock whose created request is FULL of the things that must not appear, seed
// the channel config, and read what discord.sendDiscordChannelMessage received:
//
//   • the embed carries the ref, the service type, the urgency and a deep link
//     into the permission-gated detail read;
//   • it carries NONE of: client name, handle, location, description, threat;
//   • the deep link is the tenant origin + the 1c address, or the bare address
//     when no origin resolves — never a swallowed send;
//   • the channel resolution is unchanged (per-type override, global fallback,
//     silent skip when neither is set);
//   • the handler no longer reads the roster for a name.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every table the handler read, in order. */
        tables: [] as string[],
    };
    type Pred = { op: 'eq' | 'in'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p =>
        p.op === 'eq' ? String(r[p.col]) === String(p.val) : (p.val as unknown[]).map(String).includes(String(r[p.col])));
    function makeBuilder(table: string) {
        state.tables.push(table);
        const preds: Pred[] = [];
        let cols = '';
        // The matching rows, each answering the select's JSON paths as PostgREST does.
        const settle = () => (state.rows[table] || []).filter(r => matches(r, preds)).map(r => withJsonPathItems(r, cols));
        const builder: any = {
            select: (c: string) => { cols = c; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: unknown) => unknown) => resolve({ data: settle(), error: null }),
        };
        return builder;
    }
    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        sent: [] as Array<{ channelId: string; content: any; organizationId: unknown }>,
        origin: 'https://lyra.myrsi.org' as string | null,
        originThrows: false,
        discord: 'up' as 'up' | 'silent' | 'down',
        release: (): void => undefined,
        logged: [] as Array<{ level: string; msg: string }>,
    };
});

vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const at = (level: string) => (msg: string) => { h.logged.push({ level, msg }); };
    const recorder = (): import('../lib/log').Logger => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: recorder });
    return { ...actual, log: recorder() };
});

const ORG = 'org-1';
const REQ = 'SR-TEST01';
const CLIENT = 5;
const MEMBER = 7;
const CLIENT_NAME = 'Rae Dunmore';
const HANDLE = 'Client_Handle';
const WALKIN = 'WalkIn_Handle';
const LOCATION = 'Grim HEX, pad 7';
const DESCRIPTION = 'Two crew down, one critical, pirates still on the pad';
const ADDRESS = `?view=request-detail&request=${REQ}`;

/** The created request the barrel hands back — deliberately full of what must not egress. */
const createdRequest = (extra: Record<string, unknown> = {}) => ({
    id: REQ,
    clientId: CLIENT,
    client: { id: CLIENT, name: CLIENT_NAME, rsiHandle: HANDLE },
    serviceType: 'Medical',
    location: LOCATION,
    description: DESCRIPTION,
    urgency: 'High',
    threatLevel: 'Critical',
    status: 'Submitted',
    door: 'client_home',
    ...extra,
});

vi.mock('../lib/discord.js', () => ({
    sendDiscordChannelMessage: vi.fn(async (channelId: string, content: unknown, organizationId: unknown) => {
        if (h.discord === 'down') throw new Error('discord is down');
        h.sent.push({ channelId, content, organizationId });
        if (h.discord === 'silent') await new Promise<void>((resolve) => { h.release = resolve; });
        return { messageId: 'm' };
    }),
}));
vi.mock('../lib/db/common.js', () => ({ broadcastToOrg: vi.fn(async () => undefined) }));
vi.mock('../lib/db/notifications.js', () => ({ resolveNotifications: vi.fn(async () => 0) }));
vi.mock('../lib/db.js', () => ({
    createServiceRequest: vi.fn(async () => createdRequest()),
    createAdHocServiceRequest: vi.fn(async () => createdRequest({ clientId: undefined, client: undefined, unregisteredClientRsiHandle: WALKIN, serviceType: 'Rescue', urgency: 'Low', door: 'logged_by_member' })),
    isClientCaller: vi.fn(async () => true),
    getOrgTenantUrl: vi.fn(async () => {
        if (h.originThrows) throw new Error('organizations read failed');
        return h.origin;
    }),
    supabase: h.supabase,
}));

const { requestActions } = await import('../api/actions/requests');
const { postsSettled } = await import('../lib/startedPosts');
const act = (name: keyof typeof requestActions) => requestActions[name] as unknown as (p: unknown) => Promise<unknown>;

/** The post is started and not waited for: let it land before reading what was sent. */
const landed = async <T,>(answered: T): Promise<T> => {
    for (let i = 0; i < 3; i++) await new Promise((r) => { setImmediate(r); });
    return answered;
};
const create = () => answer().then(landed);
const createAdHoc = () => answerAdHoc().then(landed);
const answer = () => act('request:create')({ newRequest: { serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High', threatLevel: 'Critical' }, userId: CLIENT, organizationId: ORG, user: { roleId: 9, permissions: ['request:create'] } });
const answerAdHoc = () => act('request:create_adhoc')({ newRequest: { serviceType: 'Rescue', location: LOCATION, description: DESCRIPTION, urgency: 'Low', threatLevel: 'None', unregisteredClientRsiHandle: WALKIN }, userId: MEMBER, organizationId: ORG });

const embedOf = (i = 0) => h.sent[i].content.embeds[0];
const field = (embed: any, name: string) => embed.fields.find((f: { name: string }) => f.name === name)?.value;

beforeEach(() => {
    h.sent.length = 0;
    h.state.tables.length = 0;
    h.origin = 'https://lyra.myrsi.org';
    h.originThrows = false;
    h.discord = 'up';
    h.logged.length = 0;
    h.state.rows = {
        settings: [
            { organization_id: ORG, key: 'discordConfig', value: { newRequestChannelId: 'chan-global' } },
            { organization_id: ORG, key: 'brandingConfig', value: { name: 'Lyra Org', iconUrl: 'https://cdn.example/icon.png' } },
        ],
        service_types: [],
        users: [{ id: CLIENT, organization_id: ORG, name: CLIENT_NAME }],
    };
});

describe('what the embed says', () => {
    it.each([
        ['request:create', create, 'Medical', 'High'],
        ['request:create_adhoc', createAdHoc, 'Rescue', 'Low'],
    ])('%s posts the ref, the service, the urgency and a deep link', async (_action, run, serviceType, urgency) => {
        await run();
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].organizationId).toBe(ORG);
        const embed = embedOf();
        expect(embed.title).toBe('New service request');
        expect(field(embed, 'Ref')).toBe(REQ);
        expect(field(embed, 'Service')).toBe(serviceType);
        expect(field(embed, 'Urgency')).toBe(urgency);
        expect(field(embed, 'Link')).toBe(`https://lyra.myrsi.org/${ADDRESS}`);
        // The org's branding footer stays (the org's own name, not the client's).
        expect(embed.footer.text).toBe('Lyra Org Ops Terminal');
    });

    it.each([
        ['request:create', create],
        ['request:create_adhoc', createAdHoc],
    ])('%s: nothing the client is, wrote or is near leaves the platform', async (_action, run) => {
        await run();
        const wire = JSON.stringify(h.sent[0].content);
        for (const secret of [CLIENT_NAME, HANDLE, WALKIN, LOCATION, DESCRIPTION, 'Two crew', 'Critical', 'Threat', 'Location', 'Description', 'Client']) {
            expect(wire).not.toContain(secret);
        }
        // Exactly the four fields — a fifth is a regression, whatever it is called.
        expect(embedOf().fields.map((f: { name: string }) => f.name)).toEqual(['Ref', 'Service', 'Urgency', 'Link']);
    });

    it('the ref is the request id, so the title no longer needs it (nothing else identifies the request)', async () => {
        await create();
        expect(JSON.stringify(h.sent[0].content)).toContain(REQ);
    });
});

describe('the deep link', () => {
    it('is the tenant origin + the 1c address, with a trailing slash on the origin tolerated', async () => {
        h.origin = 'https://lyra.myrsi.org/';
        await create();
        expect(field(embedOf(), 'Link')).toBe(`https://lyra.myrsi.org/${ADDRESS}`);
    });

    it('falls back to the bare address when the origin read fails — the send still goes out', async () => {
        h.originThrows = true;
        await create();
        expect(h.sent).toHaveLength(1);
        expect(field(embedOf(), 'Link')).toBe(ADDRESS);
    });

    it('falls back to the bare address when no origin resolves', async () => {
        h.origin = null;
        await create();
        expect(field(embedOf(), 'Link')).toBe(ADDRESS);
    });
});

describe('the channel resolution is unchanged', () => {
    it('routes to the per-type channel when the service type names one', async () => {
        h.state.rows.service_types = [{ organization_id: ORG, name: 'Medical', discord_channel_id: 'chan-medical' }];
        await create();
        expect(h.sent[0].channelId).toBe('chan-medical');
    });

    it('falls back to the global new-request channel', async () => {
        await create();
        expect(h.sent[0].channelId).toBe('chan-global');
    });

    it('sends nothing when neither is configured, and the create still succeeds', async () => {
        h.state.rows.settings = [];
        await expect(create()).resolves.toMatchObject({ id: REQ });
        expect(h.sent).toHaveLength(0);
    });
});

describe('the member never waits for Discord', () => {
    it.each([['request:create', answer], ['request:create_adhoc', answerAdHoc]])('%s answers while Discord has not', async (_action, run) => {
        h.discord = 'silent';
        await expect(run()).resolves.toMatchObject({ id: REQ });
        await landed(null);
        expect(h.sent).toHaveLength(1);
        // A process told to stop now waits for the post (server.ts gracefulShutdown).
        let settled = false;
        const wait = postsSettled(60_000).then(() => { settled = true; });
        await landed(null);
        expect(settled).toBe(false);
        h.release();
        await wait;
    });

    it.each([['request:create', answer], ['request:create_adhoc', answerAdHoc]])('%s answers when Discord is down, and the failure is logged once', async (_action, run) => {
        h.discord = 'down';
        await expect(run()).resolves.toMatchObject({ id: REQ });
        await landed(null);
        expect(h.logged.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([{ level: 'error', msg: 'discord notification failed' }]);
    });
});

describe('what the handler reads', () => {
    it('never reads the roster for a name (the users read the old embed needed is gone)', async () => {
        await create();
        expect(h.state.tables).not.toContain('users');
    });

    it("reads the org's Discord and branding settings and the service-type row, nothing else", async () => {
        await create();
        expect([...new Set(h.state.tables)].sort()).toEqual(['service_types', 'settings']);
    });
});
