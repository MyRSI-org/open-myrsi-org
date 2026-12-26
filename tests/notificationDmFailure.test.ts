import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// What a private message does with Discord's answer. The REAL notify(), lib/db/notificationDm.ts and the REAL sender
// (lib/discord.ts sendDiscordDirectMessage) over a row store, with Discord's API scripted at fetch. Discord's "cannot
// send messages to this user" (50007) is `closed`: it stamps discord_failed_at (Settings says so) and stops (no retry,
// and the member is not tried again within the hour); a message sent clears it; the DM channel is opened only when none
// is cached and the one opened is cached; a 429 is retried once, only after a wait Discord names of at most 5 s. No
// Discord id, channel id or token reaches any log line.
// =============================================================================

const DISCORD_ID = '100000000000000042';
const CH = '900000000000000011';
const CH_OLD = '900000000000000012';
const TOKEN = 'bot-token-SECRET-xyz';

type Scripted = { status: number; json?: unknown; throws?: unknown };
const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    batches: [] as Array<Promise<unknown>>,
    calls: [] as Array<{ url: string; body: string }>,
    script: [] as Array<{ match: RegExp; answer: { status: number; json?: unknown; throws?: unknown } }>,
    logs: [] as Array<{ level: string; msg: string; ctx: Record<string, unknown>; fields?: Record<string, unknown> }>,
    secretOrgs: [] as Array<string | undefined>,
}));

vi.mock('../lib/log', () => {
    const make = (ctx: Record<string, unknown>): Record<string, unknown> => {
        const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level, msg, ctx, fields }); };
        return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: (more: Record<string, unknown>) => make({ ...ctx, ...more }) };
    };
    return { log: make({}), refreshLogLevel: () => undefined };
});
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return {
        ...actual,
        supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => to.users ?? []),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));
vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: vi.fn(async (org: string | undefined, key: string) => { h.secretOrgs.push(org); return org && key === 'DISCORD_BOT_TOKEN' ? TOKEN : null; }),
}));
vi.mock('../lib/db/notificationDm', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/notificationDm')>();
    return {
        ...actual,
        messageMembersByDiscord: vi.fn((...args: Parameters<typeof actual.messageMembersByDiscord>) => {
            const run = actual.messageMembersByDiscord(...args);
            h.batches.push(run);
            return run;
        }),
    };
});

// Warm the module notify() imports lazily: cold, under coverage on a loaded box, the import outlasts settle() and its message lands in the next test.
await import('../lib/db/notificationDm');
const { notify } = await import('../lib/db/notifications');
const { sendDiscordDirectMessage } = await import('../lib/discord');

const ORG = 'org-dm-failure';
const ME = 42;
let seq = 0;

function answer(a: Scripted): Response {
    if (a.throws !== undefined) throw a.throws;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.json ?? {}, headers: new Headers() } as unknown as Response;
}
/** The next scripted answer for a URL (each used once, in order). */
const on = (match: RegExp, a: Scripted) => h.script.push({ match, answer: a });
const OPEN = /\/users\/@me\/channels$/;
const SEND = (channel: string) => new RegExp(`/channels/${channel}/messages$`);
const opens = () => h.calls.filter((c) => OPEN.test(c.url)).length;
const sends = () => h.calls.filter((c) => /\/messages$/.test(c.url)).length;

async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 0));
    await vi.dynamicImportSettled();
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(h.batches);
}
const tell = (more: Record<string, unknown> = {}) => notify({
    organizationId: ORG, to: { users: [ME] }, kind: 'fyi', category: 'work', type: `failure_${++seq}`, title: 'Deposit pending review', link: 'finances', ...more,
} as Parameters<typeof notify>[0]);
const myPrefs = () => h.db.rows('notification_preferences').find((r) => r.user_id === ME)!;
const summaries = async () => (await Promise.all(h.batches)) as Array<{ outcomes: Record<string, number>; paused: number; throttled: number }>;

beforeEach(() => {
    h.db.reset();
    h.batches = [];
    h.calls = [];
    h.script = [];
    h.logs = [];
    h.secretOrgs = [];
    h.db.rows('settings').push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'enc:stored' } });
    h.db.rows('organizations').push({ id: ORG, slug: 'alpha' });
    h.db.rows('users').push({ id: ME, organization_id: ORG, discord_id: DISCORD_ID, deleted_at: null });
    h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: ME, discord_work: true, discord_dm_channel_id: null, discord_failed_at: null });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        h.calls.push({ url, body: String(init?.body ?? '') });
        const i = h.script.findIndex((s) => s.match.test(url));
        if (i < 0) return answer({ status: 500, json: { code: 0, message: 'unscripted' } });
        const [s] = h.script.splice(i, 1);
        return answer(s.answer);
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    // Never a Discord id, a channel id or the token in a log line, whatever happened.
    const logged = JSON.stringify(h.logs);
    for (const secret of [DISCORD_ID, CH, CH_OLD, TOKEN]) expect(logged).not.toContain(secret);
});

describe('a refusal stamps the failure and stops', () => {
    it("Discord's 50007 on the message: closed, discord_failed_at stamped, the opened channel cached, no retry", async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 403, json: { code: 50007, message: 'Cannot send messages to this user' } });
        const before = Date.now();
        await tell();
        await settle();
        expect(opens()).toBe(1);
        expect(sends()).toBe(1);
        expect(Date.parse(String(myPrefs().discord_failed_at))).toBeGreaterThanOrEqual(before - 1000);
        expect(myPrefs().discord_dm_channel_id).toBe(CH);
        expect((await summaries())[0].outcomes).toEqual({ closed: 1 });
    });

    it('the stamp is this org’s row alone: a row of the same member id in another org keeps its own', async () => {
        h.db.rows('notification_preferences').push({ organization_id: 'org-elsewhere', user_id: ME, discord_work: true, discord_dm_channel_id: null, discord_failed_at: null });
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 403, json: { code: 50007, message: 'Cannot send messages to this user' } });
        await tell();
        await settle();
        const rows = h.db.rows('notification_preferences').filter((r) => r.user_id === ME);
        expect(rows.find((r) => r.organization_id === ORG)?.discord_dm_channel_id).toBe(CH);
        expect(rows.find((r) => r.organization_id === 'org-elsewhere')).toMatchObject({ discord_dm_channel_id: null, discord_failed_at: null });
    });

    it('a member refused within the hour is not tried again in it (another source, another notice)', async () => {
        myPrefs().discord_failed_at = new Date(Date.now() - 5 * 60_000).toISOString();
        myPrefs().discord_dm_channel_id = CH;
        await tell({ source: 'warehouse' });
        await settle();
        expect(h.calls).toEqual([]);
        expect((await summaries())[0].paused).toBe(1);
    });

    it("50007 when the channel is opened: closed and stamped, nothing cached", async () => {
        on(OPEN, { status: 403, json: { code: 50007, message: 'Cannot send messages to this user' } });
        await tell();
        await settle();
        expect(sends()).toBe(0);
        expect(myPrefs().discord_failed_at).toEqual(expect.any(String));
        expect(myPrefs().discord_dm_channel_id).toBeNull();
    });

    it('another refusal (a 500) is a failure, not closed: nothing stamped', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 500, json: { code: 0, message: 'Internal' } });
        await tell();
        await settle();
        expect(myPrefs().discord_failed_at).toBeNull();
        expect((await summaries())[0].outcomes).toEqual({ failed: 1 });
    });

    it('a send whose answer was lost is unconfirmed: nothing stamped', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 0, throws: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }) });
        await tell();
        await settle();
        expect(myPrefs().discord_failed_at).toBeNull();
        expect((await summaries())[0].outcomes).toEqual({ unconfirmed: 1 });
    });

    it('a send whose answer was lost keeps the hour: the next notice of the same source and kind sends nothing', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 0, throws: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }) });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell({ source: 'finance' });
        await settle();
        await tell({ source: 'finance' });
        await settle();
        expect(sends()).toBe(1);
        const both = await summaries();
        expect(both.map((s) => s.outcomes)).toEqual([{ unconfirmed: 1 }, {}]);
        expect(both[1].throttled).toBe(1);
    });
});

describe('a success clears it, and the cached channel is used', () => {
    it('a refusal over an hour old: tried through the cached channel (no open), sent, the stamp cleared', async () => {
        myPrefs().discord_failed_at = new Date(Date.now() - 2 * 3_600_000).toISOString();
        myPrefs().discord_dm_channel_id = CH;
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell();
        await settle();
        expect(opens()).toBe(0);
        expect(sends()).toBe(1);
        expect(myPrefs().discord_failed_at).toBeNull();
        expect(myPrefs().discord_dm_channel_id).toBe(CH);
    });

    it('a cached channel Discord no longer knows: opened again once, and the new one cached', async () => {
        myPrefs().discord_dm_channel_id = CH_OLD;
        on(SEND(CH_OLD), { status: 404, json: { code: 10003, message: 'Unknown Channel' } });
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell();
        await settle();
        expect(opens()).toBe(1);
        expect(sends()).toBe(2);
        expect(myPrefs().discord_dm_channel_id).toBe(CH);
    });

    it('the channel opened again is unknown too: failed after that one open (never a loop)', async () => {
        myPrefs().discord_dm_channel_id = CH_OLD;
        on(SEND(CH_OLD), { status: 404, json: { code: 10003, message: 'Unknown Channel' } });
        for (let i = 0; i < 3; i += 1) {
            on(OPEN, { status: 200, json: { id: CH } });
            on(SEND(CH), { status: 404, json: { code: 10003, message: 'Unknown Channel' } });
        }
        await tell();
        await settle();
        expect(opens()).toBe(1);
        expect(sends()).toBe(2);
        expect((await summaries())[0].outcomes).toEqual({ failed: 1 });
        // Neither unknown channel stays cached: the next notice opens afresh.
        expect(myPrefs().discord_dm_channel_id).toBeNull();
    });

    it('a channel just opened that Discord then calls unknown: failed, not opened again', async () => {
        for (let i = 0; i < 3; i += 1) {
            on(OPEN, { status: 200, json: { id: CH } });
            on(SEND(CH), { status: 404, json: { code: 10003, message: 'Unknown Channel' } });
        }
        await tell();
        await settle();
        expect(opens()).toBe(1);
        expect(sends()).toBe(1);
        expect((await summaries())[0].outcomes).toEqual({ failed: 1 });
        expect(myPrefs().discord_dm_channel_id).toBeNull();
    });

    it('the next notice reuses the channel the first opened', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell();
        await settle();
        on(SEND(CH), { status: 200, json: { id: '2' } });
        await tell({ source: 'warehouse' });
        await settle();
        expect(opens()).toBe(1);
        expect(sends()).toBe(2);
    });
});

describe('a 429 is retried once, bounded', () => {
    it('a short wait: retried once after it, then sent', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 429, json: { retry_after: 0.02, global: false } });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell();
        await settle();
        expect(sends()).toBe(2);
        expect((await summaries())[0].outcomes).toEqual({ sent: 1 });
    });

    it('limited again: no second retry; a failure, nothing stamped', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 429, json: { retry_after: 0.01 } });
        on(SEND(CH), { status: 429, json: { retry_after: 0.01 } });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell();
        await settle();
        expect(sends()).toBe(2);
        expect(myPrefs().discord_failed_at).toBeNull();
        expect((await summaries())[0].outcomes).toEqual({ failed: 1 });
    });

    it('a wait over 5 s is not waited for: no retry', async () => {
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 429, json: { retry_after: 30 } });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        const started = Date.now();
        await tell();
        await settle();
        expect(Date.now() - started).toBeLessThan(4_000);
        expect(sends()).toBe(1);
        expect((await summaries())[0].outcomes).toEqual({ failed: 1 });
    });
});

describe("the org's own bot, never the platform's", () => {
    it('the sender refuses a call without its org, and reads the token only with the org named', async () => {
        await expect(sendDiscordDirectMessage('', DISCORD_ID, null, { content: 'x' })).rejects.toThrow(/organizationId is required/);
        on(OPEN, { status: 200, json: { id: CH } });
        on(SEND(CH), { status: 200, json: { id: '1' } });
        await tell();
        await settle();
        expect(h.secretOrgs.length).toBeGreaterThan(0);
        expect(h.secretOrgs.every((o) => o === ORG)).toBe(true);
        expect(h.calls.every((c) => !c.body.includes(TOKEN))).toBe(true);
    });
});
