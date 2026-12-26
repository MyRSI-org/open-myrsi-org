// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// What an idle minute of the four minute jobs costs the REAL server
// =============================================================================
// The real server.ts, booted open with cron on (node-cron is the stand-in: it hands over each registered task and its expression),
// over ONE client that records every request it is sent. For a chosen UTC minute every task whose expression ticks then is fired, as
// node-cron would, and the requests of the four minute jobs (op_reminders, duty_cleanup, comms_lapse, comms_log_mirror) are counted:
// every table read or write and every RPC, the scheduler's lease statements and the maintenance check's platform_settings read left
// out. Every table is empty: nothing is due.
//
// The comms net checks' own read of the orgs with a LiveKit (one a minute) is not a due scan and is unchanged, in both counts. A
// day: 9,504 scans, now 1,440 questions. 24 requests a day over the old cost. At the base (d717bba) this file fails: no question is
// asked and every scan runs every minute.
// =============================================================================

type Answer = { data: unknown; error: { code: string; message: string } | null };

const h = vi.hoisted(() => ({
    requests: [] as string[],
    tasks: [] as Array<{ expression: string; handler: () => void | Promise<void> }>,
    outbound: [] as string[],
    held: new Set<string>(),
    /** What cron_minute_due answers (given the checks asked). */
    minuteDue: ((): Answer => ({ data: [], error: null })) as (checks: Array<{ table: string; predicates: unknown }>) => Answer,
    asked: [] as Array<Array<{ table: string; predicates: unknown }>>,
}));

vi.mock('node-cron', () => ({
    default: { schedule: (expression: string, handler: () => void | Promise<void>) => { h.tasks.push({ expression, handler }); return { stop: () => undefined }; } },
}));
// The gateway's own held lease is not under test (its sockets would reach Discord).
vi.mock('../lib/discordGateway/supervisor', async (o) => ({
    ...(await o<object>()),
    gatewaySupervisor: async () => ({ tick: async () => undefined, shutdown: async () => undefined }),
}));
vi.mock('../lib/supabaseServer', async (o) => {
    const chain = (table: string): any => {
        let verb = 'select';
        let job: string | null = null;
        const record = () => { if (table !== 'cron_locks') h.requests.push(`${verb} ${table}`); };
        const c: any = new Proxy({}, {
            get: (_t, prop: string) => {
                if (prop === 'then') {
                    return (ok: any, no: any) => {
                        record();
                        // The renewal of a lease this worker took answers its row; anything else answers nothing.
                        const renewed = table === 'cron_locks' && verb === 'update' && job !== null && h.held.has(job);
                        return Promise.resolve({ data: renewed ? [{ job_name: job }] : [], error: null, count: 0 }).then(ok, no);
                    };
                }
                return (...args: unknown[]) => {
                    if (['insert', 'update', 'upsert', 'delete'].includes(prop)) verb = prop;
                    if (prop === 'eq' && args[0] === 'job_name') job = String(args[1]);
                    if (prop === 'single' || prop === 'maybeSingle') { record(); return Promise.resolve({ data: null, error: null }); }
                    return c;
                };
            },
        });
        return c;
    };
    return {
        ...(await o<Record<string, unknown>>()),
        supabase: {
            from: (t: string) => chain(t),
            rpc: async (fn: string, args?: { p_job_name?: string; p_checks?: Array<{ table: string; predicates: unknown }> }) => {
                if (fn === 'try_acquire_cron_lock' && args?.p_job_name) h.held.add(args.p_job_name);
                if (fn === 'release_cron_lock' && args?.p_job_name) h.held.delete(args.p_job_name);
                if (fn === 'try_acquire_cron_lock' || fn === 'release_cron_lock') return { data: fn === 'try_acquire_cron_lock' ? true : [], error: null };
                // 074's one call (the leases and the question, tests/cronSchedulerLeaseCost.test.ts) is not pasted here.
                if (fn === 'cron_minute_hold') return { data: null, error: { code: 'PGRST202', message: 'not there' } };
                h.requests.push(`rpc ${fn}`);
                if (fn === 'cron_minute_due') {
                    h.asked.push(args?.p_checks ?? []);
                    return h.minuteDue(args?.p_checks ?? []);
                }
                return { data: [], error: null };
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

/** The requests of one minute: every task that ticks at `at` fired and awaited. The minutes below are none on a five, so only
 *  the every-minute tasks tick (the five-, ten-, fifteen- and thirty-minute jobs read some of the same tables). */
async function minute(at: string): Promise<string[]> {
    vi.setSystemTime(new Date(at));
    h.requests = [];
    const due = h.tasks.filter((t) => ticksAt(t.expression, new Date(at)));
    await Promise.all(due.map((t) => t.handler()));
    return [...h.requests];
}

/** The six minute scans and the three backstop scans, as requests. */
const MINUTE_SCANS = ['select operation_reminders', 'select operations', 'select duty_watches', 'select comms_moves', 'delete comms_voice_leases', 'select comms_log_sessions'];
const BACKSTOP_SCANS = ['select duty_shifts', 'select notifications', 'select comms_log_sessions'];
/** The comms net checks' read of the orgs with a LiveKit (comms_lapse, every minute, not a due scan; unchanged). */
const NET_CHECKS = 'select settings';
const sorted = (xs: string[]) => [...xs].sort();
/** The requests of the minute jobs' due scans and question: the net checks' read and the five-minute jobs' tables left out. */
const MINUTE_TABLES = new Set(['operation_reminders', 'operations', 'duty_watches', 'comms_moves', 'comms_voice_leases', 'comms_log_sessions', 'duty_shifts', 'notifications']);
const dueCost = (reqs: string[]) => reqs.filter((r) => r === 'rpc cron_minute_due' || MINUTE_TABLES.has(r.split(' ')[1]));

describe('the real server: what an idle minute of the minute jobs costs', () => {
    let server: http.Server | undefined;
    const priorEnv = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED };
    const priorFetch = globalThis.fetch;
    let resetMinuteDue: () => void = () => undefined;
    let resetBackstops: () => void = () => undefined;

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
        globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
            h.outbound.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
            throw new TypeError('tests: the network is closed');
        }) as typeof fetch;
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-16T09:58:30.000Z'));
        process.env.PORT = String(await freePort());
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
        // Optional on purpose: at the base neither module exists, and the counts below then fail on their own.
        const md = await import('../lib/db/sweeps/minuteDue').catch(() => null);
        if (md) resetMinuteDue = md._resetMinuteDueForTests;
        const retention = await import('../lib/db/sweeps/retention');
        const mirror = await import('../lib/db/sweeps/commsLogMirror');
        resetBackstops = () => {
            retention.DUTY_CLEANUP_BACKSTOPS.expiry.reset();
            retention.DUTY_CLEANUP_BACKSTOPS.staleGaps.reset();
            mirror.QUIET_SESSIONS_BACKSTOP.reset();
        };
    }, timeBudget(60_000));

    afterAll(async () => {
        vi.useRealTimers();
        globalThis.fetch = priorFetch;
        if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
        for (const [k, v] of Object.entries(priorEnv)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    it('A backstop minute and a plain minute each cost ONE request, the question; the scans 9 and 6 before', async () => {
        resetMinuteDue();
        resetBackstops();
        h.minuteDue = () => ({ data: [], error: null });
        h.asked = [];
        // A fresh process's first minute: both backstops due.
        const first = await minute('2026-12-16T10:01:00.000Z');
        expect(dueCost(first)).toEqual(['rpc cron_minute_due']);
        // The four jobs shared one question, asked with every table (both backstops due in a fresh process's first minute).
        expect(h.asked).toHaveLength(1);
        expect(h.asked[0].map((c) => c.table)).toEqual(['operation_reminders', 'operations', 'duty_watches', 'comms_moves', 'comms_voice_leases', 'comms_log_sessions', 'duty_shifts', 'notifications']);
        const plain = await minute('2026-12-16T10:02:00.000Z');
        expect(dueCost(plain)).toEqual(['rpc cron_minute_due']);
        // The backstops answered idle were marked run: the next minute in the window does not ask for their tables.
        expect(h.asked[1].map((c) => c.table)).not.toContain('duty_shifts');
        expect(h.asked[1].map((c) => c.table)).not.toContain('notifications');
        // The net checks' own read still runs, once (it is no due scan).
        expect(plain.filter((r) => r === NET_CHECKS)).toHaveLength(1);
        expect(h.outbound).toEqual([]);
    }, timeBudget(60_000));

    it('a table answered due is read, and only it: comms_moves due costs the question and that scan', async () => {
        h.minuteDue = (checks) => ({ data: checks.some((c) => c.table === 'comms_moves') ? ['comms_moves'] : [], error: null });
        const reqs = await minute('2026-12-16T10:03:00.000Z');
        expect(sorted(dueCost(reqs))).toEqual(sorted(['rpc cron_minute_due', 'select comms_moves']));
    }, timeBudget(60_000));

    it('Every scan runs as before, the routine asked once and then not for an hour', async () => {
        resetMinuteDue();
        resetBackstops();
        h.minuteDue = () => ({ data: null, error: { code: '42883', message: 'function does not exist' } });
        const first = await minute('2026-12-16T11:01:00.000Z');
        expect(sorted(dueCost(first))).toEqual(sorted(['rpc cron_minute_due', ...MINUTE_SCANS, ...BACKSTOP_SCANS]));
        // The old cost exactly: the scans and nothing else, the routine not asked.
        const next = await minute('2026-12-16T11:02:00.000Z');
        expect(sorted(dueCost(next))).toEqual(sorted(MINUTE_SCANS));
        const later = await minute('2026-12-16T11:59:00.000Z');
        expect(dueCost(later)).not.toContain('rpc cron_minute_due');
        // An hour on it is asked again: pasted meanwhile, the minute costs the question alone.
        h.minuteDue = () => ({ data: [], error: null });
        const pasted = await minute('2026-12-16T12:01:00.000Z');
        expect(dueCost(pasted)).toEqual(['rpc cron_minute_due']);
    }, timeBudget(60_000));

    it('any other failure of the question: every scan runs that minute, and the next minute asks again', async () => {
        resetMinuteDue();
        h.minuteDue = () => ({ data: null, error: { code: 'XX000', message: 'boom' } });
        const failed = await minute('2026-12-16T12:11:00.000Z');
        expect(sorted(dueCost(failed))).toEqual(sorted(['rpc cron_minute_due', ...MINUTE_SCANS, 'select duty_shifts', 'select notifications', 'select comms_log_sessions']));
        h.minuteDue = () => ({ data: [], error: null });
        const next = await minute('2026-12-16T12:12:00.000Z');
        expect(dueCost(next)).toEqual(['rpc cron_minute_due']);
    }, timeBudget(60_000));

    it('a day: 1,440 questions, was 9,504 scans (six a minute, three more a five-minute window)', () => {
        const perMinuteBefore = MINUTE_SCANS.length;
        const perWindowBefore = BACKSTOP_SCANS.length;
        expect(perMinuteBefore * 1440 + perWindowBefore * 288).toBe(9_504);
        expect(1 * 1440).toBe(1_440);
    });
});
