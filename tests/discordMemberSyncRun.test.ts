// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Sync all members from Discord is a server run (lib/db/memberRolesSync.ts), not a browser loop.
// admin:sync_all_member_roles answers at once with the run going; one run per org under its lease (no in-memory cooldown);
// each member's Discord read goes through the guild's paced queue (about 4 a second), a 429 waited out and the same member
// tried again, never skipped; done, failed and not-in-server counted and read back by admin:member_sync_status; Stop and a
// lost lease end it before the next member; nothing a log line or an answer holds names a Discord id or the bot token. Real
// memberRolesSync, users.syncAllMemberRoles / syncUserRoles and discord.getDiscordMember over a fake roster, a stubbed
// fetch and a fake lease.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const BOT_TOKEN = 'bot-token-that-must-never-be-logged';
const GUILD = '200000000000000001';
const [D1, D2, D3] = ['300000000000000011', '300000000000000022', '300000000000000033'];

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

const h = vi.hoisted(() => ({
    lines: [] as Array<{ level: string; msg: string; fields?: unknown }>,
    users: [] as Array<Record<string, unknown>>,
    rosterFails: false,
    /** Discord's answers per member id, taken in order; the last one repeats. */
    discord: {} as Record<string, Array<{ status: number; body?: unknown; headers?: Record<string, string> }>>,
    fetches: [] as Array<{ id: string; at: number }>,
    hold: null as Promise<void> | null,
    lease: { held: new Set<string>(), unavailable: false, renewOk: true, claims: 0, released: 0, renewals: 0 },
    /** The lease row another server holds (its worker id), read by the status. */
    elsewhere: null as string | null,
}));

vi.mock('../lib/log.js', async (importOriginal) => {
    const take = (level: string) => (msg: string, fields?: unknown) => { h.lines.push({ level, msg, fields }); };
    const log: Record<string, unknown> = { debug: take('debug'), info: take('info'), warn: take('warn'), error: take('error'), fatal: take('fatal'), trace: take('trace') };
    log.child = () => log;
    return { ...(await importOriginal<typeof import('../lib/log')>()), log };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_o: unknown, key: string) => ({ DISCORD_BOT_TOKEN: 'bot-token-that-must-never-be-logged', DISCORD_GUILD_ID: '200000000000000001' } as Record<string, string>)[key] ?? null,
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const filters: Array<[string, string, unknown]> = [];
        let size = Infinity;
        const q: Record<string, unknown> = {};
        q.select = () => q;
        for (const op of ['eq', 'is', 'gt']) q[op] = (col: string, v: unknown) => { filters.push([op, col, v]); return q; };
        q.order = () => q;
        q.limit = (n: number) => { size = n; return q; };
        const lockRows = () => (h.elsewhere ? [{ job_name: memberSyncJobOfOrg(), worker_id: h.elsewhere, locked_until: new Date(Date.now() + 60_000).toISOString() }] : []);
        const rows = () => (table === 'users' ? h.users : table === 'cron_locks' ? lockRows() : []).filter((r: Record<string, unknown>) => filters.every(([op, col, v]) =>
            op === 'eq' ? r[col] === v : op === 'is' ? (r[col] ?? null) === v
                : typeof v === 'string' && Number.isNaN(Number(v)) ? String(r[col]) > v : Number(r[col]) > Number(v)));
        q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
        q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(h.rosterFails
            ? { data: null, error: { code: 'XX000', message: 'boom' }, count: null }
            : { data: rows().slice(0, size), error: null, count: rows().length }).then(ok, bad);
        return q;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cronLock.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/cronLock')>()),
    withCronClaim: async (job: string, _hold: number, fn: () => Promise<void>) => {
        if (h.lease.unavailable) return 'unavailable';
        if (h.lease.held.has(job)) return 'held';
        h.lease.held.add(job);
        h.lease.claims++;
        try { await fn(); return 'ran'; } finally { h.lease.held.delete(job); h.lease.released++; }
    },
    holdCronLease: async () => { h.lease.renewals++; return h.lease.renewOk; },
}));

const { startMemberRolesSync, memberRolesSyncStatus, stopMemberRolesSync, memberSyncJobOf, _resetMemberSyncRuns, MEMBER_SYNC_RUNNING_WORDS, MEMBER_SYNC_UNAVAILABLE_WORDS, MEMBER_SYNC_RENEW_MS } = await import('../lib/db/memberRolesSync');
const { _resetMemberReadQueues, MEMBER_READ_ATTEMPTS, MEMBER_READ_SPACING_MS, SINGLE_MEMBER_READ_ATTEMPTS, SINGLE_MEMBER_READ_MAX_WAIT_MS } = await import('../lib/discord');
const { syncUserRoles, SYNC_NOT_IN_SERVER } = await import('../lib/db/users');
const { fullPermissionMap } = await import('../api/services');

function memberSyncJobOfOrg(): string { return `discord_member_sync:${ORG}`; }
const member = (id: number, discordId: string) => ({ id, organization_id: ORG, discord_id: discordId, role_id: 2, rank_id: null, discord_synced_at: null, departed_at: null, deleted_at: null });
const answer = (a: Answer) => new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json', ...(a.headers ?? {}) } });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    _resetMemberSyncRuns();
    _resetMemberReadQueues();
    h.lines = [];
    h.users = [member(1, D1), member(2, D2), member(3, D3)];
    h.rosterFails = false;
    h.discord = { [D1]: [{ status: 429, body: { retry_after: 0.5, global: false } }, { status: 404 }], [D2]: [{ status: 500, body: { code: 0 } }], [D3]: [{ status: 404 }] };
    h.fetches = [];
    h.hold = null;
    h.lease = { held: new Set<string>(), unavailable: false, renewOk: true, claims: 0, released: 0, renewals: 0 };
    h.elsewhere = null;
    vi.stubGlobal('fetch', async (url: string) => {
        const id = String(url).split('/').pop() as string;
        h.fetches.push({ id, at: Date.now() });
        if (h.hold) await h.hold;
        const queue = h.discord[id] ?? [{ status: 404 }];
        return answer(queue.length > 1 ? queue.shift() as Answer : queue[0]);
    });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

/** Lets the run go until it ends. */
const drain = async () => { for (let i = 0; i < 40 && (await memberRolesSyncStatus(ORG)).state === 'running'; i++) await vi.advanceTimersByTimeAsync(1000); };

describe('admin:sync_all_member_roles is a server run', () => {
    it('answers at once with the run going, then counts each member: a 429 waited out and retried, a failure, not in the server', async () => {
        let release!: () => void;
        h.hold = new Promise<void>((r) => { release = r; });
        const started = await startMemberRolesSync(ORG);
        expect(started.state).toBe('running');
        expect(h.lease.claims).toBe(1);
        release();
        h.hold = null;
        await drain();
        const status = await memberRolesSyncStatus(ORG);
        expect(status).toMatchObject({ state: 'finished', total: 3, done: 0, failed: 1, notInServer: 2, cut: false });
        expect(status.endedAt).not.toBeNull();
        expect(h.fetches.map((f) => f.id)).toEqual([D1, D1, D2, D3]);
        expect(h.fetches[1].at - h.fetches[0].at).toBeGreaterThanOrEqual(500);
        expect(h.lease.released).toBe(1);
    });

    it('paces one guild\'s reads: each a spacing after the last, about four a second', async () => {
        h.users = [member(1, D3), member(2, D2), member(3, D1)];
        h.discord = {};
        await startMemberRolesSync(ORG);
        await drain();
        const gaps = h.fetches.slice(1).map((f, i) => f.at - h.fetches[i].at);
        expect(gaps).toHaveLength(2);
        for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(MEMBER_READ_SPACING_MS);
        expect(await memberRolesSyncStatus(ORG)).toMatchObject({ state: 'finished', notInServer: 3 });
    });

    it('a member Discord keeps limiting is counted failed after the last attempt, and the run goes on', async () => {
        h.discord[D1] = [{ status: 429, body: { retry_after: 0.25 } }];
        await startMemberRolesSync(ORG);
        await drain();
        expect(h.fetches.filter((f) => f.id === D1)).toHaveLength(MEMBER_READ_ATTEMPTS);
        expect(await memberRolesSyncStatus(ORG)).toMatchObject({ state: 'finished', failed: 2, notInServer: 1 });
    });

    it('a bot token Discord rejects ends the run as failed at that member: no other member is read', async () => {
        h.discord[D1] = [{ status: 401, body: { code: 0 } }];
        await startMemberRolesSync(ORG);
        await drain();
        expect(h.fetches.map((f) => f.id)).toEqual([D1]);
        expect(await memberRolesSyncStatus(ORG)).toMatchObject({ state: 'failed', total: 3, failed: 1, done: 0, notInServer: 0 });
    });

    it('one run per org: a second start while it runs answers the same run, and claims nothing', async () => {
        let release!: () => void;
        h.hold = new Promise<void>((r) => { release = r; });
        await startMemberRolesSync(ORG);
        const again = await startMemberRolesSync(ORG);
        expect(again.state).toBe('running');
        expect(h.lease.claims).toBe(1);
        release();
        h.hold = null;
        await drain();
    });

    it('the lease held elsewhere is 409 in words; a lease that cannot be read is 503 and starts nothing', async () => {
        h.lease.held.add(memberSyncJobOf(ORG));
        await expect(startMemberRolesSync(ORG)).rejects.toMatchObject({ message: MEMBER_SYNC_RUNNING_WORDS, httpStatus: 409, clientCode: 'MEMBER_SYNC_RUNNING' });
        h.lease.held.clear();
        h.lease.unavailable = true;
        await expect(startMemberRolesSync(ORG)).rejects.toMatchObject({ message: MEMBER_SYNC_UNAVAILABLE_WORDS, httpStatus: 503 });
        expect(h.fetches).toEqual([]);
        expect((await memberRolesSyncStatus(ORG)).state).toBe('idle');
    });

    it('no cooldown: a finished run can be started again at once', async () => {
        await startMemberRolesSync(ORG);
        await drain();
        expect((await startMemberRolesSync(ORG)).state).toBe('running');
        await drain();
        expect(h.lease.claims).toBe(2);
    });

    it('Stop ends the run before its next member (the one in flight is counted)', async () => {
        let release!: () => void;
        h.hold = new Promise<void>((r) => { release = r; });
        await startMemberRolesSync(ORG);
        await vi.advanceTimersByTimeAsync(0);
        expect(stopMemberRolesSync(ORG).state).toBe('running');
        release();
        h.hold = null;
        await drain();
        const status = await memberRolesSyncStatus(ORG);
        expect(status.state).toBe('stopped');
        expect(status.done + status.failed + status.notInServer).toBe(1);
        expect(h.lease.released).toBe(1);
    });

    it('a lease lost at its renewal stops the run there, said as lost (never Stopped: nobody pressed Stop)', async () => {
        h.users = Array.from({ length: 300 }, (_, i) => member(i + 1, `3000000000000${String(10000 + i)}`));
        h.discord = {};
        h.lease.renewOk = false;
        await startMemberRolesSync(ORG);
        await drain();
        const status = await memberRolesSyncStatus(ORG);
        expect(status.state).toBe('lost');
        expect(h.lease.renewals).toBe(1);
        // The renewal falls due after MEMBER_SYNC_RENEW_MS of reads at the paced rate: fewer than every member was read.
        expect(status.notInServer).toBeGreaterThan(0);
        expect(status.notInServer).toBeLessThan(300);
        expect(status.notInServer).toBeLessThanOrEqual(Math.ceil(MEMBER_SYNC_RENEW_MS / MEMBER_READ_SPACING_MS) + 1);
    });

    it('a roster that cannot be read is a failed run, never a finished one', async () => {
        h.rosterFails = true;
        await startMemberRolesSync(ORG);
        await drain();
        expect(await memberRolesSyncStatus(ORG)).toMatchObject({ state: 'failed', total: null });
    });

    it('nothing logged or answered names a Discord id, the guild or the bot token', async () => {
        await startMemberRolesSync(ORG);
        await drain();
        const said = JSON.stringify(h.lines) + JSON.stringify(await memberRolesSyncStatus(ORG)) + JSON.stringify(stopMemberRolesSync(ORG));
        expect(h.lines.length).toBeGreaterThan(0);
        for (const secret of [BOT_TOKEN, GUILD, D1, D2, D3]) expect(said).not.toContain(secret);
    });

    // The lease is renewed on the clock, so one member's 429 waits (up to five, each up to a minute) never outlive the 120 s hold; and
    // a run this server does not hold (another server's, or one a restart left) reads as running elsewhere, never idle.
    it('the lease is renewed every MEMBER_SYNC_RENEW_MS while one member\'s 429 waits go on', async () => {
        h.users = [member(1, D1)];
        h.discord = { [D1]: [{ status: 429, body: { retry_after: 50 } }, { status: 429, body: { retry_after: 50 } }, { status: 429, body: { retry_after: 50 } }, { status: 404 }] };
        await startMemberRolesSync(ORG);
        for (let i = 0; i < 200 && (await memberRolesSyncStatus(ORG)).state === 'running'; i++) await vi.advanceTimersByTimeAsync(1000);
        expect(await memberRolesSyncStatus(ORG)).toMatchObject({ state: 'finished', notInServer: 1 });
        expect(h.fetches).toHaveLength(4);
        expect(h.lease.renewals).toBeGreaterThanOrEqual(Math.floor(150_000 / MEMBER_SYNC_RENEW_MS) - 1);
    });

    it('a run another server holds reads as elsewhere with no counts; this server\'s own hold, or none, does not', async () => {
        h.elsewhere = 'other-host:4242';
        expect(await memberRolesSyncStatus(ORG)).toMatchObject({ state: 'elsewhere', total: null, done: 0 });
        h.elsewhere = null;
        expect((await memberRolesSyncStatus(ORG)).state).toBe('idle');
        await startMemberRolesSync(ORG);
        await drain();
        h.elsewhere = 'other-host:4242';
        expect((await memberRolesSyncStatus(ORG)).state).toBe('elsewhere');
    });

    it('the start, the status and Stop sit on the sync\'s own permission', () => {
        for (const action of ['admin:sync_all_member_roles', 'admin:member_sync_status', 'admin:stop_member_sync']) {
            expect(fullPermissionMap[action], action).toBe('admin:config:discord');
        }
    });
});

describe("A single member's sync reads through the same paced queue, a 429 waited out and tried once more", () => {
    /** What a single sync answered or threw, as text, with the clock run on until it settles. */
    const single = async (id: number): Promise<string> => {
        let out: string | null = null;
        void syncUserRoles(id, ORG, { bypassCooldown: true }).then((v) => { out = String(v); }, (e: unknown) => { out = `threw ${(e as Error).message}`; });
        for (let i = 0; i < 40 && out === null; i++) await vi.advanceTimersByTimeAsync(500);
        return out ?? 'still waiting';
    };

    it('one 429 is waited out by its retry_after and the same member read again', async () => {
        expect(await single(1)).toBe(SYNC_NOT_IN_SERVER);
        expect(h.fetches.map((f) => f.id)).toEqual([D1, D1]);
        expect(h.fetches[1].at - h.fetches[0].at).toBeGreaterThanOrEqual(500);
    });

    it('Discord that keeps limiting is said in words after SINGLE_MEMBER_READ_ATTEMPTS reads, never more', async () => {
        h.discord[D1] = [{ status: 429, body: { retry_after: 0.25 } }];
        expect(SINGLE_MEMBER_READ_ATTEMPTS).toBe(2);
        expect(await single(1)).toBe('threw Discord is limiting requests. Try again shortly.');
        expect(h.fetches.filter((f) => f.id === D1)).toHaveLength(SINGLE_MEMBER_READ_ATTEMPTS);
    });

    it('a wait Discord asks for past the single cap is cut to it (a person is waiting)', async () => {
        h.discord[D1] = [{ status: 429, body: { retry_after: 120 } }, { status: 404 }];
        expect(await single(1)).toBe(SYNC_NOT_IN_SERVER);
        expect(h.fetches[1].at - h.fetches[0].at).toBe(SINGLE_MEMBER_READ_MAX_WAIT_MS);
    });

    it("two single syncs in a row are spaced as the run's reads are", async () => {
        expect(await single(3)).toBe(SYNC_NOT_IN_SERVER);
        expect(await single(3)).toBe(SYNC_NOT_IN_SERVER);
        expect(h.fetches).toHaveLength(2);
        expect(h.fetches[1].at - h.fetches[0].at).toBeGreaterThanOrEqual(MEMBER_READ_SPACING_MS);
    });
});
