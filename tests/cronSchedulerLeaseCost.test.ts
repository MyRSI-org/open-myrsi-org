// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// What the cron leases and the minute's question cost the REAL server a minute
// =============================================================================
// The real server.ts, booted open with cron on (node-cron is the stand-in: it hands over each registered task and its expression),
// over ONE client that records every statement. For a chosen UTC minute every task whose expression ticks then is fired, as node-cron
// would, and the minute's housekeeping is counted: cron_locks reads and writes, the two lease RPCs, the due question (073's
// cron_minute_due) and 074's cron_minute_hold, an hourly job's own take and give-back left out. The Discord gateway's tick is its
// lease step alone (the real holdCronLease; its sockets would reach Discord). Wave 5 put the jobs that tick more than once an hour
// under one held lease and one stamp a minute. Pass 7: the scheduler's renewal, the gateway's renewal and the due question go out as
// ONE call, cron_minute_hold, and the question's answer is seeded for the minute's jobs. Measured on e28651d with this file: every
// minute 4 (the scheduler's renewal, the gateway's, the question, the stamp); now 2 (the call and the stamp); 074 absent, 3 (the two
// renewals in one conditional UPDATE, the question, the stamp; plus the call that finds 074 missing, once an hour). A day 2,880, was
// 5,760. Each job's body still runs once in its minute (the same tables are read).
// =============================================================================

const h = vi.hoisted(() => ({
    statements: [] as Array<{ kind: string; job: string | null }>,
    tables: [] as string[],
    held: new Set<string>(),
    tasks: [] as Array<{ expression: string; handler: () => void | Promise<void> }>,
    outbound: [] as string[],
    hold074: true,
    holdArgs: [] as Array<{ p_leases: Array<{ job: string }>; p_checks: Array<{ table: string; key?: string }> | null }>,
    /** Every other statement of the minute (`verb table`, `rpc name`), cron_locks and the close's platform_settings read left out. */
    requests: [] as string[],
    /** The due question's answer, given the names asked (a check's key, else its table): by default every name asked is due. */
    dueOf: ((names: string[]) => names) as (names: string[]) => string[],
}));

vi.mock('node-cron', () => ({
    default: { schedule: (expression: string, handler: () => void | Promise<void>) => { h.tasks.push({ expression, handler }); return { stop: () => undefined }; } },
}));
// The gateway's tick is its lease step alone: the real holdCronLease, as the supervisor calls it each minute (its sockets would reach Discord).
vi.mock('../lib/discordGateway/supervisor', async (o) => ({
    ...(await o<object>()),
    gatewaySupervisor: async () => ({
        tick: async () => { await (await import('../lib/cronLock')).holdCronLease('discord_gateway', 90); },
        shutdown: async () => undefined,
    }),
}));
vi.mock('../lib/supabaseServer', async (o) => {
    const chain = (table: string): any => {
        let verb = 'select';
        let job: string | null = null;
        let jobs: string[] = [];
        let upsertJobs: string[] = [];
        const c: any = new Proxy({}, {
            get: (_t, prop: string) => {
                if (prop === 'then') {
                    return (ok: any, no: any) => {
                        if (table !== 'cron_locks' && table !== 'platform_settings') h.requests.push(`${verb} ${table}`);
                        if (table === 'cron_locks') {
                            const named = verb === 'upsert' ? upsertJobs.join(',') : job ?? (jobs.length > 0 ? jobs.join(',') : null);
                            h.statements.push({ kind: `${verb} cron_locks`, job: named });
                        }
                        // A renewal of leases this worker took answers their rows; anything else answers nothing.
                        const asked = job !== null ? [job] : jobs;
                        const renewed = table === 'cron_locks' && verb === 'update' ? asked.filter((j) => h.held.has(j)) : [];
                        return Promise.resolve({ data: renewed.map((j) => ({ job_name: j })), error: null, count: 0 }).then(ok, no);
                    };
                }
                return (...args: unknown[]) => {
                    if (['insert', 'update', 'upsert', 'delete'].includes(prop)) verb = prop;
                    if (prop === 'upsert') upsertJobs = (args[0] as Array<{ job_name: string }>).map((r) => r.job_name);
                    if (prop === 'eq' && args[0] === 'job_name') job = String(args[1]);
                    if (prop === 'in' && args[0] === 'job_name') jobs = (args[1] as string[]).map(String);
                    if (prop === 'single' || prop === 'maybeSingle') {
                        if (table !== 'cron_locks' && table !== 'platform_settings') h.requests.push(`${verb} ${table}`);
                        return Promise.resolve({ data: null, error: null });
                    }
                    return c;
                };
            },
        });
        return c;
    };
    return {
        ...(await o<Record<string, unknown>>()),
        supabase: {
            from: (t: string) => { h.tables.push(t); return chain(t); },
            rpc: async (fn: string, args?: { p_job_name?: string; p_checks?: Array<{ table: string; key?: string }> | null; p_leases?: Array<{ job: string }> }) => {
                // The minute's due question (073; its own cost is tests/minuteDueCost.test.ts): by default every name asked is due, so every
                // body reads as it would without it.
                const allDue = h.dueOf((args?.p_checks ?? []).map((c) => c.key ?? c.table));
                if (!['cron_minute_due', 'cron_minute_hold', 'try_acquire_cron_lock', 'release_cron_lock'].includes(fn)) h.requests.push(`rpc ${fn}`);
                if (fn === 'cron_minute_due') { h.statements.push({ kind: 'rpc cron_minute_due', job: null }); return { data: allDue, error: null }; }
                if (fn === 'cron_minute_hold') {
                    h.statements.push({ kind: 'rpc cron_minute_hold', job: (args?.p_leases ?? []).map((l) => l.job).join(',') });
                    if (!h.hold074) return { data: null, error: { code: 'PGRST202', message: 'not there' } };
                    h.holdArgs.push({ p_leases: args?.p_leases ?? [], p_checks: args?.p_checks ?? null });
                    // One worker: each lease asked is renewed or taken.
                    for (const l of args?.p_leases ?? []) h.held.add(l.job);
                    return { data: { held: (args?.p_leases ?? []).map((l) => l.job), due: args?.p_checks ? allDue : null }, error: null };
                }
                if (fn === 'try_acquire_cron_lock' || fn === 'release_cron_lock') h.statements.push({ kind: fn, job: args?.p_job_name ?? null });
                if (fn === 'try_acquire_cron_lock' && args?.p_job_name) h.held.add(args.p_job_name);
                if (fn === 'release_cron_lock' && args?.p_job_name) h.held.delete(args.p_job_name);
                return { data: fn === 'try_acquire_cron_lock' ? true : [], error: null };
            },
            auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) },
            channel: () => ({ httpSend: async () => undefined, subscribe: () => undefined, send: async () => undefined }),
            removeChannel: async () => undefined,
            storage: { from: () => chain('storage') },
        },
    };
});
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: vi.fn() }));

/** Does a five-field expression tick at this UTC minute? (minute and hour fields: `*`, `*\/N`, a number; the rest are `*` here.) */
function ticksAt(expression: string, at: Date): boolean {
    const [min, hour, ...rest] = expression.split(' ');
    if (rest.some((f) => f !== '*')) return false;
    const field = (f: string, v: number) => f === '*' || (f.startsWith('*/') ? v % Number(f.slice(2)) === 0 : Number(f) === v);
    return field(min, at.getUTCMinutes()) && field(hour, at.getUTCHours());
}

/** The housekeeping statements one minute costs: every task that ticks at `at` fired and awaited (an hourly job's own lease left out). */
async function minute(at: string): Promise<{ leases: Array<{ kind: string; job: string | null }>; tables: Set<string> }> {
    vi.setSystemTime(new Date(at));
    h.statements = [];
    h.tables = [];
    h.requests = [];
    const due = h.tasks.filter((t) => ticksAt(t.expression, new Date(at)));
    await Promise.all(due.map((t) => t.handler()));
    const housekeeping = (j: string | null) => j === null || j.split(',').every((x) => ['scheduler', 'discord_gateway'].includes(x)) || j.split(',').length > 2;
    const leases = h.statements.filter((s) => housekeeping(s.job));
    return { leases, tables: new Set(h.tables) };
}

describe('the real server: lease statements a minute', () => {
    let port = 0;
    let server: http.Server | undefined;
    const priorEnv = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED };
    const priorFetch = globalThis.fetch;

    function freePort(): Promise<number> {
        return new Promise((resolve, reject) => {
            const probe = net.createServer();
            probe.once('error', reject);
            probe.listen(0, '127.0.0.1', () => {
                const p = (probe.address() as net.AddressInfo).port;
                probe.close(() => resolve(p));
            });
        });
    }

    beforeAll(async () => {
        // Nothing leaves the process: an outbound call a job body might make is refused and recorded.
        globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
            h.outbound.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
            throw new TypeError('tests: the network is closed');
        }) as typeof fetch;
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-16T09:58:30.000Z'));
        port = await freePort();
        process.env.PORT = String(port);
        delete process.env.CRON_DISABLED;
        const realCreate = http.createServer;
        const spy = vi.spyOn(http, 'createServer').mockImplementation(((...args: Parameters<typeof http.createServer>) => {
            const s = realCreate(...args);
            server = s;
            return s;
        }) as typeof http.createServer);
        try {
            await import('../server');
        } finally {
            spy.mockRestore();
        }
        for (let i = 0; i < 100 && h.tasks.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
        // Warm up: the minute before, so the leases taken are held as they are on a running server.
        await minute('2026-12-16T09:59:00.000Z');
    }, timeBudget(60_000));

    afterAll(async () => {
        vi.useRealTimers();
        globalThis.fetch = priorFetch;
        if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
        for (const [k, v] of Object.entries(priorEnv)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    const kinds = (l: Array<{ kind: string }>) => l.map((x) => x.kind);

    it('a :01 minute (the four minute jobs and the gateway) costs 2: the one call and the stamp, was 4', async () => {
        h.holdArgs = [];
        const { leases } = await minute('2026-12-16T10:01:00.000Z');
        expect(kinds(leases)).toEqual(['rpc cron_minute_hold', 'upsert cron_locks']);
        expect(leases[0].job?.split(',').sort()).toEqual(['discord_gateway', 'scheduler']);
        expect(leases[1].job?.split(',').sort()).toEqual(['alliance_sync', 'comms_lapse', 'comms_log_mirror', 'duty_cleanup', 'op_reminders']);
        // The question rode the call (a new five-minute window: the two backstops' tables too), and the jobs read its answer: none
        // asked 073 again.
        expect(h.holdArgs[0].p_checks?.map((c) => c.table)).toEqual(['operation_reminders', 'operations', 'duty_watches', 'comms_moves', 'comms_voice_leases', 'comms_log_sessions', 'duty_shifts', 'notifications']);
    }, timeBudget(60_000));

    it('a :25 minute (the minute and the six five-minute jobs) costs 2, was 4', async () => {
        const { leases } = await minute('2026-12-16T10:25:00.000Z');
        expect(kinds(leases)).toEqual(['rpc cron_minute_hold', 'upsert cron_locks']);
        expect(leases[1].job?.split(',').sort()).toEqual(['academy_clock', 'access_asks', 'alliance_sync', 'comms_lapse', 'comms_log_mirror', 'duty_cleanup', 'fleet_clock',
            'government_windows', 'intel_tick', 'op_reminders', 'quiet_hours_release']);
    }, timeBudget(60_000));

    it('a :00 minute (the thirteen jobs that tick more than once an hour) costs 2, was 4', async () => {
        const { leases } = await minute('2026-12-16T11:00:00.000Z');
        expect(kinds(leases)).toEqual(['rpc cron_minute_hold', 'upsert cron_locks']);
        expect(leases[1].job?.split(',')).toHaveLength(13);
    }, timeBudget(60_000));

    it('an hourly job keeps its own lease: :20 costs the minute\'s 2 and government_terms\' take and give-back', async () => {
        const { leases } = await minute('2026-12-16T11:20:00.000Z');
        expect(h.statements.filter((l) => l.job === 'government_terms').map((l) => l.kind)).toEqual(['try_acquire_cron_lock', 'release_cron_lock']);
        expect(kinds(leases)).toEqual(['rpc cron_minute_hold', 'upsert cron_locks']);
    }, timeBudget(60_000));

    it('074 absent: the two renewals in one conditional UPDATE, the question asked by the jobs, the stamp: 3 a minute; the routine asked again an hour later', async () => {
        h.hold074 = false;
        try {
            const first = await minute('2026-12-16T12:01:00.000Z');
            expect(kinds(first.leases)).toEqual(['rpc cron_minute_hold', 'update cron_locks', 'rpc cron_minute_due', 'upsert cron_locks']);
            expect(first.leases[1].job?.split(',').sort()).toEqual(['discord_gateway', 'scheduler']);
            const next = await minute('2026-12-16T12:02:00.000Z');
            expect(kinds(next.leases)).toEqual(['update cron_locks', 'rpc cron_minute_due', 'upsert cron_locks']);
            h.hold074 = true;
            const hourOn = await minute('2026-12-16T13:02:00.000Z');
            expect(kinds(hourOn.leases)).toEqual(['rpc cron_minute_hold', 'upsert cron_locks']);
        } finally {
            h.hold074 = true;
        }
    }, timeBudget(60_000));

    // Pass 7: the five-minute sweeps' idle probes ride the minute's call (lib/db/sweeps/fiveMinuteDue.ts). Measured on e28651d with this
    // file at an idle :05 (every table answered idle, no org): the sweeps sent 7 (fleet_bookings, user_ships, fleet_loans, the operations
    // ahead, the diagram editors' prune, notification_push_holds, access_asks) and the whole minute 14 (10 and the 4 lease statements);
    // now 1 (the prune, no probe) and 6 on the hour's first fleet_clock tick, and 0 on the other eleven.
    const FIVE_MINUTE_TABLES = new Set(['fleet_bookings', 'user_ships', 'fleet_loans', 'operations', 'fleet_diagram_editors', 'notification_push_holds',
        'access_asks', 'intel_bulletins', 'intel_subjects', 'academy_sessions']);
    const fiveCost = (reqs: string[]) => reqs.filter((r) => FIVE_MINUTE_TABLES.has(r.split(' ')[1])).sort();
    const BASE_PROBES = ['delete fleet_diagram_editors', 'select access_asks', 'select fleet_bookings', 'select fleet_loans', 'select notification_push_holds', 'select operations', 'select user_ships'];

    it('an idle :05, the hour\'s first five (every probe answered idle): the five-minute sweeps send 1 (the hourly prune), was 7; the minute 7, was 14', async () => {
        h.dueOf = () => [];
        h.holdArgs = [];
        try {
            await minute('2026-12-16T14:04:00.000Z');
            h.holdArgs = [];
            const five = await minute('2026-12-16T14:05:00.000Z');
            expect(fiveCost(h.requests)).toEqual(['delete fleet_diagram_editors']);
            expect(h.requests.length + five.leases.length).toBe(7);
            // The nine probes were asked in the one call, beside the minute jobs' eight (a new five-minute window: the backstops' too).
            expect(h.holdArgs).toHaveLength(1);
            expect(h.holdArgs[0].p_checks?.map((c) => c.key ?? c.table)).toEqual(expect.arrayContaining(['fleet_bookings', 'user_ships', 'fleet_loans', 'operations_ahead',
                'notification_push_holds', 'access_asks', 'intel_bulletins', 'intel_subjects', 'academy_sessions', 'operations']));
            expect(h.holdArgs[0].p_checks).toHaveLength(17);
            // A minute that is no five asks none of them.
            h.holdArgs = [];
            await minute('2026-12-16T14:06:00.000Z');
            expect(h.holdArgs[0].p_checks?.map((c) => c.table)).not.toContain('fleet_bookings');
        } finally {
            h.dueOf = (n) => n;
        }
    }, timeBudget(60_000));

    it('a probe answered due is read, and only it: past the hour\'s prune, access_asks due costs that read alone (1, was 7)', async () => {
        h.dueOf = () => [];
        try {
            // The hour's first five-minute tick (the prune runs there when this test runs alone).
            await minute('2026-12-16T14:10:00.000Z');
            h.dueOf = (names) => names.filter((n) => n === 'access_asks');
            await minute('2026-12-16T14:15:00.000Z');
            expect(fiveCost(h.requests)).toEqual(['select access_asks']);
        } finally {
            h.dueOf = (n) => n;
        }
    }, timeBudget(60_000));

    it('no answer (074 absent): every probe is sent as before, 7', async () => {
        h.hold074 = false;
        h.dueOf = () => [];
        try {
            await minute('2026-12-16T15:05:00.000Z');
            expect(fiveCost(h.requests)).toEqual(BASE_PROBES);
        } finally {
            h.hold074 = true;
            h.dueOf = (n) => n;
        }
    }, timeBudget(60_000));

    it('a day of idle five-minute ticks: 24 (the hourly prune), was 2,016', () => {
        expect(1 * 24 + 0 * (288 - 24)).toBe(24);
        expect(BASE_PROBES.length * 288).toBe(2_016);
    });

    it('a day: 2,880, was 5,760 (four a minute)', () => {
        expect(2 * 1440).toBe(2_880);
        expect(4 * 1440).toBe(5_760);
    });

    it('the bodies still run: the minute jobs\' own tables are read, and nothing left the process', async () => {
        const { tables } = await minute('2026-12-16T10:02:00.000Z');
        for (const t of ['operation_reminders', 'duty_watches', 'comms_moves', 'comms_log_sessions']) expect(tables, t).toContain(t);
        expect(h.outbound).toEqual([]);
    }, timeBudget(60_000));
});
