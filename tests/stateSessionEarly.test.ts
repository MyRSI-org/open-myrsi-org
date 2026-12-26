// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';

// =============================================================================
// The cold-request preamble: a state read with a session cookie starts its session read in api/query.ts's handler, beside the
// settings read and the org lookup, and handleState takes it where it read it before.
//
//   - The refusals that come first (the force-logout watermark, the close, a suspended org) answer what they answered, without
//     waiting for the read: each answers while the read is still out, and the read is dropped unread. Its rejection reaches
//     nobody: no unhandled rejection and no log line. The one statement a refused request may waste is the member row's first
//     (the owner's acceptance): the rest of the read (its fallback and log lines, the clearance lapse's reads) runs only when it
//     is taken, so nothing else is added whatever the database answers or whoever the member is.
//   - A read begun early and taken answers exactly what sessionMember answers, with the same statements, in every case.
//   - A read that is taken is judged as before: a failed one logs and answers as to a visitor; a session of another org
//     is refused by the same binding check.
//   - Nothing is started for a request that would not have read the session: no cookie, a landing host, a public target,
//     a retired subset, a subset that is not one string, and the other authed targets. Each sends exactly the statements
//     it sent at af34684 (recorded there over this world).
// =============================================================================

type Fake = import('./helpers/fakePostgrest').FakePostgrest;
interface Held { table: string; go: () => void; fail: (e: unknown) => void }
const h = vi.hoisted(() => ({ fake: null as unknown as Fake, holdUsers: false, held: [] as Held[] }));

vi.mock('../lib/maintenanceAdmin', async (real) => ({ ...(await real<typeof import('../lib/maintenanceAdmin')>()), passesMaintenance: async () => false }));
vi.mock('../lib/installation.js', async (real) => ({ ...(await real<typeof import('../lib/installation.js')>()), THE_ORG_ID: '11111111-1111-4111-8111-111111111111' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { worldFrom } = await import('./fixtures/personnelRecordWavesWorld');
    h.fake = makeFakePostgrest();
    const inner = worldFrom(h.fake);
    // While `holdUsers` is on, every users statement waits at its `then` until the test lets it through or fails it.
    const from = (table: string): unknown => {
        const wrap = (b: Record<string, unknown>): unknown => new Proxy(b, {
            get(target, prop) {
                const v = target[prop as string];
                if (prop === 'then' && table === 'users' && h.holdUsers && typeof v === 'function') {
                    return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) => new Promise<void>((go, fail) => {
                        h.held.push({ table, go, fail });
                    }).then(() => (v as (f: typeof onF, r?: typeof onR) => Promise<unknown>).call(target, onF, onR)).then(undefined, onR);
                }
                if (typeof v !== 'function') return v;
                return (...args: unknown[]) => {
                    const r = (v as (...x: unknown[]) => unknown).apply(target, args);
                    return r && typeof r === 'object' ? wrap(r as Record<string, unknown>) : r;
                };
            },
        });
        return wrap(inner(table) as Record<string, unknown>);
    };
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from,
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
            auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
        },
    };
});

const { cache } = await import('../lib/cache');
const { _resetOrgContextCache } = await import('../lib/context');
const { signToken } = await import('../lib/auth');
const { refreshLogLevel } = await import('../lib/log');
const { closedRefusal } = await import('../lib/maintenanceWindow');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { sessionMember, startSessionMember } = await import('../lib/live/admit');
const { resetClearanceFloors } = await import('../lib/db/clearanceLapse');
const { default: handler, ORG_SUSPENDED_NOTICE } = await import('../api/query');
const W = await import('./fixtures/personnelRecordWavesWorld');

type Row = Record<string, unknown>;
const NOW_MS = Date.parse(W.NOW);
const TENANT = `${W.SLUG}.localhost:3000`;
const FORCED_OUT = { message: 'Session expired. Please log in again.', force_logout: true };

function mockRes() {
    const res = { statusCode: 0, body: undefined as unknown, headers: {} as Record<string, unknown> } as {
        statusCode: number; body: unknown; headers: Record<string, unknown>;
        status(c: number): unknown; json(b: unknown): unknown; setHeader(k: string, v: unknown): unknown; set(k: string, v: unknown): unknown;
        end(): unknown; send(b: unknown): unknown; type(t: string): unknown;
    };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.send = (b: unknown) => { res.body = b; return res; };
    res.end = () => res;
    res.type = () => res;
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.set = res.setHeader;
    return res;
}

/** The world, with these platform settings rows (key, value) and a change to the org's row. */
function seed(settings: Array<[string, unknown]> = [], org: Row = {}): void {
    W.seedWorld(h.fake, { member: [...MEMBER_DEFAULT_PERMS], dispatcher: [...DISPATCHER_DEFAULT_PERMS] });
    const tables = h.fake.tables as Record<string, Row[]>;
    tables.platform_settings = settings.map(([key, value]) => ({ key, value }));
    Object.assign(tables.organizations[0], org);
    cache.clear();
    _resetOrgContextCache();
}

const token = (userId = W.STAFF) => signToken({ userId, memberCreatedAt: W.SESSION_CREATED });

interface Sent { status: number; body: unknown; tables: string[] }

async function send(query: Record<string, unknown>, headers: Record<string, string>): Promise<Sent> {
    const req = { method: 'GET', query, headers, ip: '127.0.0.1', socket: {} };
    const res = mockRes();
    const from = h.fake.calls.length;
    await handler(req as never, res as never);
    const tables = h.fake.calls.slice(from).map((c) => c.table);
    return { status: res.statusCode, body: JSON.parse(JSON.stringify(res.body ?? null)) as unknown, tables };
}

const sorted = (xs: string[]) => [...xs].sort();

// Every log line and every unhandled rejection while a case runs.
const lines: string[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(e); };
let restoreWrites: () => void = () => undefined;
const savedLevel = process.env.LOG_LEVEL;

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW_MS));
    process.env.LOG_LEVEL = 'debug';
    refreshLogLevel();
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write;
    restoreWrites = () => { process.stdout.write = out; process.stderr.write = err; };
    process.on('unhandledRejection', onUnhandled);
});
afterAll(() => {
    restoreWrites();
    process.off('unhandledRejection', onUnhandled);
    process.env.LOG_LEVEL = savedLevel;
    refreshLogLevel();
    vi.useRealTimers();
});
afterEach(() => {
    h.holdUsers = false;
    for (const x of h.held.splice(0)) x.go();
});

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

const WINDOW = (over: Row): Row => ({
    v: 1, id: 'w-1', rev: 3, notice_id: null, scope: 'platform_wide', pause_at: null,
    close_at: new Date(NOW_MS - 60 * 60_000).toISOString(), expected_end: new Date(NOW_MS + 60 * 60_000).toISOString(),
    first_expected_end: null, paused_at: null, closed_at: null, title: 'Database move', still_works: 'Nothing',
    update: null, created_at: null, created_by: null, ...over,
});

/** A refusal that comes before the session is taken: its settings and org row, and what it answered at af34684. */
const REFUSALS: Record<string, { settings: Array<[string, unknown]>; org?: Row; status: number; body: () => unknown; before: string[] }> = {
    suspended_org: {
        settings: [], org: { suspended_at: '2026-12-01T00:00:00+00:00' },
        status: 403, body: () => ({ suspended: true, notice: ORG_SUSPENDED_NOTICE }), before: ['platform_settings', 'organizations'],
    },
    force_logout: {
        settings: [['force_logout_timestamp', new Date(NOW_MS + 1_000).toISOString()]],
        status: 401, body: () => FORCED_OUT, before: ['platform_settings'],
    },
    close_bare_tenants_only: {
        settings: [['maintenance_mode', true], ['maintenance_message', 'Back soon.']],
        status: 503, body: () => closedRefusal({ maintenance_mode: true, maintenance_message: 'Back soon.' }, NOW_MS), before: ['platform_settings'],
    },
    close_bare_platform_wide: {
        settings: [['maintenance_mode', true], ['maintenance_scope', 'platform_wide']],
        status: 503, body: () => closedRefusal({ maintenance_mode: true }, NOW_MS), before: ['platform_settings'],
    },
    close_window_by_clock: {
        settings: [['maintenance_window', WINDOW({})]],
        status: 503, body: () => closedRefusal({ maintenance_window: WINDOW({}) }, NOW_MS), before: ['platform_settings'],
    },
    close_window_by_hand: {
        settings: [['maintenance_window', WINDOW({ scope: 'tenants_only', close_at: new Date(NOW_MS + 60 * 60_000).toISOString(), expected_end: new Date(NOW_MS + 2 * 60 * 60_000).toISOString(), closed_at: new Date(NOW_MS - 60_000).toISOString() })]],
        status: 503,
        body: () => closedRefusal({ maintenance_window: WINDOW({ scope: 'tenants_only', close_at: new Date(NOW_MS + 60 * 60_000).toISOString(), expected_end: new Date(NOW_MS + 2 * 60 * 60_000).toISOString(), closed_at: new Date(NOW_MS - 60_000).toISOString() }) }, NOW_MS),
        before: ['platform_settings'],
    },
};

describe('a refusal before the session is taken answers as it did, without waiting for the read', () => {
    it.each(Object.keys(REFUSALS).map((k) => [k]))('%s: the same status and body while the session read is still out', async (key) => {
        const r = REFUSALS[key];
        seed(r.settings, r.org);
        h.holdUsers = true;
        lines.length = 0;
        unhandled.length = 0;
        const got = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
        expect({ status: got.status, body: got.body }).toEqual({ status: r.status, body: r.body() });
        // The answer went while the read was out: it never waited for it.
        expect(h.held.length).toBe(1);
        // Failed after the answer: nobody hears it, no unhandled rejection, no log line.
        for (const x of h.held.splice(0)) x.fail(new Error('connection reset'));
        await settle();
        expect(unhandled).toEqual([]);
        expect(lines.filter((l) => l.trim())).toEqual([]);
    });

    it.each(Object.keys(REFUSALS).map((k) => [k]))('%s: the one statement it may add is the session read', async (key) => {
        const r = REFUSALS[key];
        for (const cold of [true, false]) {
            seed(r.settings, r.org);
            if (!cold) await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
            const got = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
            const before = cold ? r.before : [];
            expect(sorted(got.tables)).toEqual(sorted([...before, 'users']));
        }
    });
});

describe('a refusal costs the member row\'s first statement and nothing else, whatever it answers', () => {
    // The read failed on the database: the fallback statement, its warning and the error line belong to a read that is taken.
    it.each(Object.keys(REFUSALS).map((k) => [k]))('%s: one users statement and no log line when the read fails', async (key) => {
        const r = REFUSALS[key];
        seed(r.settings, r.org);
        let failedUsers = 0;
        W.failWhere((s) => { if (s.table === 'users') { failedUsers++; return true; } return false; });
        lines.length = 0;
        unhandled.length = 0;
        try {
            const got = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
            await settle();
            await settle();
            expect({ status: got.status, body: got.body }).toEqual({ status: r.status, body: r.body() });
        } finally {
            W.failWhere(null);
        }
        expect({ failedUsers, logged: lines.filter((l) => l.trim()), unhandled }).toEqual({ failedUsers: 1, logged: [], unhandled: [] });
    });

    // A member whose clearance may have lapsed (level 4 or more, reviewed over 12 months ago): the lapse's reads (the release
    // notice, the clearance levels) belong to a read that is taken.
    it.each(Object.keys(REFUSALS).map((k) => [k]))('%s: a member whose clearance may have lapsed costs only the users read', async (key) => {
        const r = REFUSALS[key];
        seed(r.settings, r.org);
        const me = (h.fake.tables as Record<string, Row[]>).users.find((u) => u.id === W.STAFF)!;
        me.clearance_level = { id: 9, level: 5, name: 'TS', description: 'Top' };
        me.clearance_reviewed_at = '2025-01-01T00:00:00+00:00';
        resetClearanceFloors();
        const from = h.fake.calls.length;
        const got = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
        await settle();
        expect({ status: got.status, body: got.body }).toEqual({ status: r.status, body: r.body() });
        expect(sorted(h.fake.calls.slice(from).map((c) => c.table))).toEqual(sorted([...r.before, 'users']));
    });

    // Production's close: the owner's Discord id is set, so the maintenance pass reads the member's (a bounded users read) before
    // it refuses a member who is not the owner. That read was there before; the early session read adds its one statement.
});

describe('a read begun early and taken answers what sessionMember answers', () => {
    const tablesOf = (from: number) => h.fake.calls.slice(from).map((c) => c.table);
    /** Statements failWhere answered with an error (the fake records none of them). */
    let failHits = 0;
    const failUsers = (first: number) => { let n = 0; W.failWhere((s) => { if (s.table === 'users' && n++ < first) { failHits++; return true; } return false; }); };
    /** The answer as JSON (a rejection's words when it rejects), the statements it sent and those failed. */
    async function outcome(read: () => Promise<unknown>): Promise<{ answer: unknown; tables: string[]; failed: number }> {
        const from = h.fake.calls.length;
        const failedFrom = failHits;
        let answer: unknown;
        try {
            answer = JSON.parse(JSON.stringify(await read())) as unknown;
        } catch (e) {
            answer = { rejected: (e as Error).message };
        }
        await settle();
        return { answer, tables: tablesOf(from), failed: failHits - failedFrom };
    }
    const CASES: Record<string, { arrange: () => void; tok?: () => string; kind: string; tables: string[]; failed: number }> = {
        member: { arrange: () => undefined, kind: 'member', tables: ['users'], failed: 0 },
        first_select_fails_then_fallback: { arrange: () => failUsers(1), kind: 'member', tables: ['users'], failed: 1 },
        profile_embed_missing: {
            arrange: () => { h.fake.failEmbed('users', 'member_profiles', 'PGRST200'); }, kind: 'member', tables: ['users', 'users'], failed: 0,
        },
        clearance_may_have_lapsed: {
            arrange: () => {
                const me = (h.fake.tables as Record<string, Row[]>).users.find((u) => u.id === W.STAFF)!;
                me.clearance_level = { id: 9, level: 5, name: 'TS', description: 'Top' };
                me.clearance_reviewed_at = '2025-01-01T00:00:00+00:00';
            },
            kind: 'member', tables: ['users', 'release_notices', 'security_clearances'], failed: 0,
        },
        number_held_by_another: {
            arrange: () => undefined, tok: () => signToken({ userId: W.STAFF, memberCreatedAt: '2020-01-01T00:00:00.000Z' }),
            kind: 'unbound', tables: ['users'], failed: 0,
        },
        member_gone: { arrange: () => undefined, tok: () => token(W.MISSING), kind: 'gone', tables: ['users', 'users'], failed: 0 },
        read_fails_both_ways: { arrange: () => failUsers(2), kind: 'rejected', tables: [], failed: 2 },
        not_our_token: { arrange: () => undefined, tok: () => 'not-a-token', kind: 'refused', tables: [], failed: 0 },
    };
    it.each(Object.keys(CASES).map((k) => [k]))('%s: the same answer and the same statements', async (key) => {
        const c = CASES[key];
        const tok = c.tok ?? (() => token());
        try {
            seed();
            resetClearanceFloors();
            c.arrange();
            const plain = await outcome(() => sessionMember(tok()));
            seed();
            resetClearanceFloors();
            c.arrange();
            const early = await outcome(() => startSessionMember(tok()).take());
            expect(early).toEqual(plain);
            const answer = plain.answer as { kind?: string; rejected?: string };
            expect({ kind: answer.kind ?? (answer.rejected ? 'rejected' : ''), tables: plain.tables, failed: plain.failed }).toEqual({ kind: c.kind, tables: c.tables, failed: c.failed });
        } finally {
            W.failWhere(null);
        }
    });
});

describe('a session read that is taken is judged as before', () => {
    it('a failed read logs as it did and answers as to a visitor', async () => {
        seed();
        h.holdUsers = true;
        lines.length = 0;
        unhandled.length = 0;
        const pending = send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
        while (h.held.length === 0) await settle();
        h.holdUsers = false;
        for (const x of h.held.splice(0)) x.fail(new Error('connection reset'));
        const got = await pending;
        expect({ status: got.status, body: got.body }).toEqual({ status: 403, body: { message: 'Forbidden: You do not have access to this organization.' } });
        expect(lines.filter((l) => l.includes('the session on a read could not be resolved'))).toHaveLength(1);
        expect(unhandled).toEqual([]);
    });

    it('a session of another org is refused by the same binding check', async () => {
        seed();
        const tables = h.fake.tables as Record<string, Row[]>;
        const stranger = { ...tables.users.find((u) => u.id === W.STAFF)!, id: 77, organization_id: '22222222-2222-4222-8222-222222222222' };
        tables.users.push(stranger);
        const got = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token(77)}` });
        expect({ status: got.status, body: got.body }).toEqual({ status: 403, body: { message: 'Forbidden: You do not have access to this organization.' } });
    });

    it('a pause or a window announced leaves the read alone: the answer is the one with no window', async () => {
        seed();
        const plain = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
        expect(plain.status).toBe(200);
        const pauseAt = new Date(NOW_MS - 60_000).toISOString();
        const later = { close_at: new Date(NOW_MS + 60 * 60_000).toISOString(), expected_end: new Date(NOW_MS + 2 * 60 * 60_000).toISOString() };
        for (const w of [WINDOW({ ...later, pause_at: pauseAt }), WINDOW({ ...later, pause_at: new Date(NOW_MS + 30 * 60_000).toISOString() })]) {
            seed([['maintenance_window', w]]);
            const got = await send({ target: 'state', subset: 'operations' }, { host: TENANT, cookie: `myrsi_session=${token()}` });
            expect({ status: got.status, body: got.body }).toEqual({ status: plain.status, body: plain.body });
        }
    });
});

/** Requests that start no session read, and the statements each sent at af34684 (cold, then warm), sorted. */
const UNCHANGED: Record<string, { query: Record<string, unknown>; headers: () => Record<string, string>; cold: string[]; warm: string[] }> = {
    no_cookie: {
        query: { target: 'state', subset: 'operations' }, headers: () => ({ host: TENANT }),
        cold: ['organizations', 'platform_settings'], warm: [],
    },
    retired_subset: {
        query: { target: 'state', subset: 'warrants' }, headers: () => ({ host: TENANT, cookie: `myrsi_session=${token()}` }),
        cold: ['office_grant_policy', 'organization_bans', 'organizations', 'platform_settings', 'roles', 'users'], warm: ['office_grant_policy', 'organization_bans', 'users'],
    },
    subset_not_one_string: {
        query: { target: 'state', subset: ['operations', 'hr'] }, headers: () => ({ host: TENANT, cookie: `myrsi_session=${token()}` }),
        cold: ['platform_settings'], warm: [],
    },
    public_validate_slug: {
        query: { target: 'validate-slug', slug: 'newname' }, headers: () => ({ host: TENANT, cookie: `myrsi_session=${token()}` }),
        cold: [], warm: [],
    },
    public_orgs: {
        query: { target: 'orgs' }, headers: () => ({ host: 'localhost:3000', cookie: `myrsi_session=${token()}` }),
        cold: [], warm: [],
    },
    feed_with_cookie: {
        query: { target: 'feed' }, headers: () => ({ host: TENANT, cookie: `myrsi_session=${token()}` }),
        cold: ['platform_settings'], warm: [],
    },
};

describe('nothing starts for a request that would not have read the session', () => {
    it.each(Object.keys(UNCHANGED).map((k) => [k]))('%s: exactly the statements it sent before, cold and warm', async (key) => {
        const u = UNCHANGED[key];
        seed();
        const cold = await send(u.query, u.headers());
        const warm = await send(u.query, u.headers());
        expect(sorted(cold.tables)).toEqual(u.cold);
        expect(sorted(warm.tables)).toEqual(u.warm);
    });
});
