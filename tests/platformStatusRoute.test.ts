// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockRes, storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// GET /api/status and lib/platformHealth.ts
// =============================================================================
// The real handler, the real health state, the real settings read and cache, over a client that counts every call. The wiring in
// server.ts (public, its own limiter, untouched by a close): tests/maintenanceRoutes.test.ts.
//
// Mutation-proved: down on one failure (the single-failure case); the 15 s gap removed from the probe or the state machine (no database
// call when cached; two failures 5 s apart); a success not clearing; "fresh" counting as a success (the cached-blob case); the
// stale rule removed (two blips); the bound removed (the hanging read); closed and down swapped; a stored key added to the answer.

const h = vi.hoisted(() => ({
    rows: [] as Array<{ key: string; value: unknown }>,
    settingsReads: 0,
    probes: 0,
    /** What the next read or probe does: answer, error, or never answer. */
    db: 'up' as 'up' | 'error' | 'hang' | 'missing',
    notices: [] as Array<Record<string, unknown>>,
}));

const answer = (data: unknown) => {
    if (h.db === 'hang') return new Promise(() => undefined);
    if (h.db === 'error') return Promise.resolve({ data: null, error: { code: '08006', message: 'connection failure' } });
    if (h.db === 'missing') return Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } });
    return Promise.resolve({ data, error: null });
};
vi.mock('../lib/supabaseServer', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    supabase: {
        from: (table: string) => (table === 'platform_announcements' ? (() => {
            const c: any = new Proxy({}, {
                get: (_t, verb: string) => (verb === 'then'
                    ? (ok: any, no: any) => Promise.resolve({ data: h.notices, error: null }).then(ok, no)
                    : () => c),
            });
            return c;
        })() : {
            // readPlatformSettings awaits select() itself; the probe chains .limit() on it.
            select: () => {
                const thenable: any = {
                    limit: () => { h.probes++; return answer([{ key: 'k' }]); },
                    then: (ok: any, no: any) => { h.settingsReads++; return answer(h.rows).then(ok, no); },
                };
                return thenable;
            },
        }),
    },
}));
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: vi.fn() }));

const statusFn = (await import('../api/status')).default;
const { OUTAGE_DEFAULT_WORDS } = await import('../api/status');
const health = await import('../lib/platformHealth');
const { cache } = await import('../lib/cache');
const notices = await import('../lib/db/tenantNotices');
const { getPlatformSettings, _forgetSettingsReadsInFlight } = await import('../lib/db/platform');

const T0 = Date.parse('2026-11-10T02:30:00.000Z');
const SEC = 1000;
const status = async (host = 'acme.myrsi.org') => {
    const res = mockRes();
    await statusFn({ headers: { host } } as any, res);
    return res;
};
const body = async (host?: string) => (await status(host)).body;
const seconds = async (n: number) => { await vi.advanceTimersByTimeAsync(n * SEC); };
const calls = () => h.settingsReads + h.probes;

beforeEach(async () => {
    vi.useFakeTimers({ now: T0, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    h.rows = [];
    h.db = 'up';
    h.notices = [];
    health._resetPlatformHealthForTests();
    notices._resetTenantNoticesForTests();
    // One clean read: the settings layer's last known window is this process's memory, and an earlier test's must not serve here.
    // An earlier test's hung read is still in flight on a fake clock that is gone: a fresh read must not join it (single flight).
    _forgetSettingsReadsInFlight();
    cache.invalidate('platform_settings');
    await getPlatformSettings();
    cache.invalidate('platform_settings');
    h.settingsReads = 0;
    h.probes = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('no database call when cached', () => {
    it('the first poll asks once each; every poll inside 15 s asks nothing', async () => {
        await status();
        expect(h.settingsReads).toBe(1);
        expect(h.probes).toBe(1);
        const before = calls();
        for (let i = 0; i < 5; i++) {
            await seconds(1);
            expect((await status()).statusCode).toBe(200);
        }
        expect(calls()).toBe(before);
    });

    it('past 15 s: one probe, and the settings still come from the cache', async () => {
        await status();
        await seconds(15);
        await status();
        expect(h.probes).toBe(2);
        expect(h.settingsReads).toBe(1);
    });

    it('many pollers at once share one probe', async () => {
        await Promise.all(Array.from({ length: 10 }, () => status()));
        expect(h.probes).toBe(1);
    });

    it('a poller arriving while a probe is in flight waits for that answer, and starts nothing new', async () => {
        await status();
        await seconds(15);
        h.db = 'hang';
        const probes = h.probes;
        const first = status();
        let secondDone = false;
        const second = status().then(() => { secondDone = true; });
        await seconds(1);
        expect(secondDone).toBe(false);
        expect(h.probes).toBe(probes + 1);
        await seconds(1);
        await Promise.all([first, second]);
        expect(secondDone).toBe(true);
    });

    it('a fresh answer is no-store: a proxy must not hold it', async () => {
        const res = await status();
        expect(res.headers['Cache-Control']).toBe('no-store');
    });
});

describe('down: two failures 15 s apart, never one, and one success clears it', () => {
    it('one failed probe is not down', async () => {
        await status();
        h.db = 'error';
        await seconds(15);
        expect((await body()).state).toBe('up');
    });

    it('two failed probes 15 s apart are down, with the first failure as the start', async () => {
        h.db = 'error';
        const first = await body();
        expect(first.state).toBe('up');
        expect(first.outage).toBeNull();
        await seconds(15);
        const b = await body();
        expect(b.state).toBe('down');
        expect(b.outage).toEqual({
            ref: 'INC-20261110-0230',
            since: new Date(T0).toISOString(),
            checkedAt: new Date(T0 + 15 * SEC).toISOString(),
            words: OUTAGE_DEFAULT_WORDS,
        });
    });

    it('a poll under 15 s after the first failure adds nothing: the probe is not asked again', async () => {
        h.db = 'error';
        await status();
        const probes = h.probes;
        await seconds(5);
        expect((await body()).state).toBe('up');
        expect(h.probes).toBe(probes);
    });

    it('a failed settings read and a failed probe in the same poll are one moment, never two failures', async () => {
        h.db = 'error';
        expect((await body()).state).toBe('up');
    });

    it('one success clears it, at once', async () => {
        h.db = 'error';
        await status();
        await seconds(15);
        expect((await body()).state).toBe('down');
        h.db = 'up';
        await seconds(15);
        const b = await body();
        expect(b.state).toBe('up');
        expect(b.outage).toBeNull();
    });

    it('a success between two failures starts the count again', async () => {
        h.db = 'error';
        await status();
        h.db = 'up';
        await seconds(15);
        await status();
        h.db = 'error';
        await seconds(15);
        expect((await body()).state).toBe('up');
    });

    it('two blips minutes apart with nothing asked between are not an outage', async () => {
        h.db = 'error';
        await status();
        await seconds(600);
        expect((await body()).state).toBe('up');
        await seconds(15);
        expect((await body()).state).toBe('down');
    });

    it('a cached settings blob saying "fresh" is not a success: only a probe clears', async () => {
        h.db = 'error';
        await status();
        await seconds(15);
        await status();
        // A real settings read lands (the cache is full again) while the probe still fails.
        cache.set('platform_settings', {}, 30_000);
        await seconds(1);
        expect((await body()).state).toBe('down');
    });

    it('a schema-cache fault is a failure: every read in the app is failing with it', async () => {
        h.db = 'missing';
        await status();
        await seconds(15);
        expect((await body()).state).toBe('down');
    });

    it('a probe that never answers is a failure at the bound, and the poll waits no longer than that', async () => {
        await status();
        h.db = 'hang';
        await seconds(15);
        const poll = status();
        let done = false;
        void poll.then(() => { done = true; });
        await seconds(1);
        expect(done).toBe(false);
        await seconds(1);
        expect(done).toBe(true);
        expect(health.platformHealth().checkedAt).toBe(new Date(T0 + 17 * SEC).toISOString());
    });

    it('settings that cannot be read in time and a database that hangs: the answer comes at the bound, from what was last known', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('closed') }];
        expect((await body()).state).toBe('closed');
        cache.invalidate('platform_settings');
        h.db = 'hang';
        await seconds(15);
        const poll = status();
        await seconds(2);
        expect((await poll).body.state).toBe('closed');
    });

    const goDown = async () => {
        h.db = 'error';
        await status();
        await seconds(15);
        return (await body()).outage.words;
    };
    const incident = (over: Record<string, unknown>) => ({
        id: 'n1', title: 'The database is unreachable.', kind: 'incident', audience: 'all', component: 'database', still_works: 'x', ...over,
    });

    it('with no live incident the outage has its own words', async () => {
        expect(await goDown()).toBe(OUTAGE_DEFAULT_WORDS);
    });

    it('the last live incident this process read, about the whole platform and addressed to everyone, is what we know: it outlives the database', async () => {
        h.notices = [incident({})];
        await notices.getPlatformNoticesStamp(T0);
        expect(await goDown()).toBe('The database is unreachable.');
    });

    it.each([
        ['addressed to members only', { audience: 'members' }],
        ['about one part (a member\'s Discord)', { component: 'discord' }],
        ['not an incident', { kind: 'maintenance' }],
    ])('an unauthenticated page never carries a notice %s', async (_label, over) => {
        h.notices = [incident(over)];
        await notices.getPlatformNoticesStamp(T0);
        expect(await goDown()).toBe(OUTAGE_DEFAULT_WORDS);
    });

    it('a later read that finds none clears it', async () => {
        h.notices = [incident({})];
        await notices.getPlatformNoticesStamp(T0);
        expect(notices.lastKnownIncidentWords()).toBe('The database is unreachable.');
        h.notices = [];
        cache.invalidatePrefix('platform_notices:');
        await notices.getPlatformNoticesStamp(T0);
        expect(notices.lastKnownIncidentWords()).toBeNull();
    });
});

describe('the state', () => {
    it('up, with nothing to tell', async () => {
        expect(await body()).toEqual({ state: 'up', window: null, outage: null });
    });

    it('announced: up, and the window is there for the strip', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('announced') }];
        const b = await body();
        expect(b.state).toBe('up');
        expect(b.window.phase).toBe('announced');
    });

    it('paused and closed', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('paused') }];
        expect((await body()).state).toBe('paused');
        cache.invalidate('platform_settings');
        h.rows = [{ key: 'maintenance_window', value: storedWindow('closed') }];
        expect((await body()).state).toBe('closed');
    });

    it('a bare close: closed, with no window and no clock', async () => {
        h.rows = [{ key: 'maintenance_mode', value: true }];
        const b = await body();
        expect(b.state).toBe('closed');
        expect(b.window).toBeNull();
    });

    it('a planned close while the database moves is the closed page, never the outage page', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('closed') }];
        await status();
        h.db = 'error';
        await seconds(15);
        await status();
        await seconds(15);
        const b = await body();
        expect(health.platformHealth().down).toBe(true);
        expect(b.state).toBe('closed');
        expect(b.outage).toBeNull();
    });

    it('an outage in the pause is the outage page: nothing loads', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('paused') }];
        await status();
        h.db = 'error';
        await seconds(15);
        await status();
        await seconds(15);
        expect((await body()).state).toBe('down');
    });

    it('whatever its scope, a window is seen on every address: they are all the one organisation', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('closed', { scope: 'tenants_only' }) }];
        for (const host of ['myrsi.org', 'manage.myrsi.org', 'acme.myrsi.org', '192.168.1.20:3000']) {
            expect((await body(host)).state, host).toBe('closed');
        }
    });

    it('a platform-wide window covers them all', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('closed') }];
        for (const host of ['myrsi.org', 'manage.myrsi.org', 'acme.myrsi.org']) expect((await body(host)).state, host).toBe('closed');
    });

    it('no email offer in any state: email was dropped from v16.0 (2026-11-04), so the answer has no tellMe', async () => {
        h.db = 'error';
        await status();
        await seconds(15);
        const b = await body();
        expect(b.state).toBe('down');
        expect('tellMe' in b).toBe(false);
    });
});

describe('the public shape', () => {
    it('exactly its keys, and the window\'s projection: never an id, the rev, the scope, who made it, or anything added later', async () => {
        h.rows = [
            { key: 'maintenance_window', value: storedWindow('closed', { somethingAddedLater: 'leak-me-not', update: { words: 'Copy finished.', at: new Date(T0).toISOString(), next_at: null } }) },
            { key: 'force_logout_timestamp', value: '2026-01-01T00:00:00.000Z' },
            { key: 'internal_only', value: 'leak-me-not' },
            { key: 'maintenance_started_at', value: '2026-11-10T00:00:00.000Z' },
        ];
        const b = await body();
        expect(Object.keys(b).sort()).toEqual(['outage', 'state', 'window']);
        expect(Object.keys(b.window).sort()).toEqual(['closeAt', 'expectedEnd', 'firstExpectedEnd', 'pauseAt', 'phase', 'reference', 'stillWorks', 'title', 'update'].sort());
        expect(b.window.update.words).toBe('Copy finished.');
        const text = JSON.stringify(b);
        for (const leak of ['leak-me-not', 'win-1', 'notice-9', 'operator-uid', 'platform_wide', 'created', 'force_logout', '2026-01-01', '"rev"']) {
            expect(text, leak).not.toContain(leak);
        }
    });

    it('an outage says when and what, never the error or who is affected', async () => {
        h.db = 'error';
        await status();
        await seconds(15);
        const text = JSON.stringify((await body()).outage);
        expect(text).not.toContain('08006');
        expect(text).not.toContain('connection failure');
    });
});
