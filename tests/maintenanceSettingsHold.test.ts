// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// A close stays a close: the first read of a new process, and a read overtaken by a write
// =============================================================================
// The real settings read, the real cron lock and the real /api/status answer over a store the test steers. Each case is a new process
// (vi.resetModules), because what is under test is what a process holds before it has read anything.
//
// Mutation-proved: lastKnownMaintenance()'s hold removed (every "holds" case); the table-absent blob back on the bare defaults (the
// schema reload case); settingsReadFresh set by a write or by an overtaken read (the two "does not lift" cases); the generation
// compare removed, or the bump dropped from either writer (the read-in-flight cases).

const h = vi.hoisted(() => ({
    rows: [] as Array<{ key: string; value: unknown }>,
    mode: 'ok' as 'ok' | 'fail' | 'absent' | 'hang' | 'deferred',
    deferred: [] as Array<() => void>,
    reads: 0,
    rpcs: [] as string[],
}));

vi.mock('../lib/supabaseServer', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    supabase: {
        from: () => ({
            select: () => {
                h.reads++;
                if (h.mode === 'fail') return Promise.resolve({ data: null, error: { code: '08006', message: 'connection failure' } });
                if (h.mode === 'absent') return Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } });
                if (h.mode === 'hang') return new Promise(() => undefined);
                if (h.mode === 'deferred') {
                    const snapshot = h.rows.map((r) => ({ ...r }));
                    return new Promise((resolve) => { h.deferred.push(() => resolve({ data: snapshot, error: null })); });
                }
                return Promise.resolve({ data: h.rows.map((r) => ({ ...r })), error: null });
            },
            upsert: (rows: unknown) => {
                for (const r of (Array.isArray(rows) ? rows : [rows]) as Array<{ key: string; value: unknown }>) {
                    h.rows = [...h.rows.filter((x) => x.key !== r.key), { key: r.key, value: r.value }];
                }
                return Promise.resolve({ error: null });
            },
        }),
        rpc: async (fn: string) => { h.rpcs.push(fn); return { data: true, error: null }; },
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) },
    },
}));
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: vi.fn() }));

async function newProcess() {
    vi.resetModules();
    const platform = await import('../lib/db/platform');
    const { cache } = await import('../lib/cache');
    const { maintenancePhase } = await import('../lib/maintenanceWindow');
    const lock = await import('../lib/cronLock');
    const phase = async () => maintenancePhase(await platform.getPlatformSettings(), Date.now());
    /** The next read goes to the store (the 30 s cache has run out). */
    const expire = () => cache.invalidate('platform_settings');
    return { platform, phase, expire, lock };
}

const answerDeferred = () => h.deferred.splice(0).forEach((go) => go());

beforeEach(() => {
    h.rows = [];
    h.mode = 'ok';
    h.deferred = [];
    h.reads = 0;
    h.rpcs = [];
});
afterEach(() => { vi.useRealTimers(); });

describe('a process that has never had a fresh read holds', () => {
    it('a restart in a close and a failed first read: closed, platform-wide, no job started and no lease taken', async () => {
        h.rows = [{ key: 'maintenance_mode', value: true }, { key: 'maintenance_scope', value: 'platform_wide' }];
        h.mode = 'fail';
        const p = await newProcess();
        const blob = await p.platform.getPlatformSettings();
        expect(blob.maintenance_mode).toBe(true);
        expect(blob.maintenance_scope).toBe('platform_wide');
        const job = vi.fn(async () => undefined);
        await p.lock.withCronLease('duty_cleanup', 50, job);
        expect(await p.lock.withCronClaim('some_claim', 50, job)).toBe('held');
        expect(job).not.toHaveBeenCalled();
        expect(h.rpcs).toEqual([]);
    });

    it('a first read past the 3 s bound is a failed read: closed, though a write could land', async () => {
        h.mode = 'hang';
        const p = await newProcess();
        vi.useFakeTimers();
        const answered = p.phase();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await answered).toBe('closed');
    });

    it('a schema reload on the first read (the code a missing table gives): closed, and the origin still says what it is', async () => {
        h.mode = 'absent';
        const p = await newProcess();
        expect(await p.phase()).toBe('closed');
        expect((await p.platform.getPlatformSettingsWithOrigin()).origin).toBe('table-absent');
    });

    it('it cannot tell: a row that says open is held too, and the first read that answers opens it with no restart', async () => {
        h.rows = [{ key: 'maintenance_mode', value: false }];
        h.mode = 'fail';
        const p = await newProcess();
        expect(await p.phase()).toBe('closed');
        h.mode = 'ok';
        expect(await p.phase()).toBe('none');
    });

    it('after that first read, a failed read keeps what it read: open stays open', async () => {
        const p = await newProcess();
        expect(await p.phase()).toBe('none');
        h.mode = 'fail';
        p.expire();
        expect(await p.phase()).toBe('none');
    });

    it('a write alone does not lift it: one key says nothing about the close', async () => {
        h.mode = 'fail';
        const p = await newProcess();
        await p.platform.updatePlatformSetting('signups_closed_message', 'Soon.');
        expect(await p.phase()).toBe('closed');
    });

    it('an answer overtaken by a write does not lift it', async () => {
        h.mode = 'deferred';
        const p = await newProcess();
        const inFlight = p.platform.getPlatformSettings();
        await p.platform.updatePlatformSetting('signups_closed_message', 'Soon.');
        answerDeferred();
        await inFlight;
        h.mode = 'fail';
        expect(await p.phase()).toBe('closed');
    });

    it('only the close is held: the other keys keep their fail-closed defaults', async () => {
        h.mode = 'fail';
        const p = await newProcess();
        expect(await p.platform.getPlatformSettings()).toMatchObject({ signups_enabled: false, news_enabled: false, roadmap_enabled: false });
        expect(await p.platform.getPlatformSettings()).not.toHaveProperty('maintenance_window');
    });

    it('/api/status says closed with no outage, and so does the answer that cannot wait on the read', async () => {
        h.mode = 'fail';
        const p = await newProcess();
        expect(p.platform.lastKnownMaintenanceSettings()).toEqual({ maintenance_mode: true, maintenance_scope: 'platform_wide' });
        const { readPlatformStatus } = await import('../api/status');
        expect(await readPlatformStatus('myrsi.org', Date.now())).toMatchObject({ state: 'closed', window: null, outage: null });
    });
});

describe('a read in flight when a write lands', () => {
    const CLOSE = { maintenance_mode: true, maintenance_scope: 'platform_wide' };

    it('Close now: the older answer is not cached, and not remembered when the database then drops', async () => {
        h.rows = [{ key: 'maintenance_mode', value: false }, { key: 'maintenance_message', value: 'Before the close.' }];
        const p = await newProcess();
        expect(await p.phase()).toBe('none');
        p.expire();
        h.mode = 'deferred';
        const inFlight = p.platform.getPlatformSettingsWithOrigin();
        await p.platform.writePlatformSettingsTogether(CLOSE);
        answerDeferred();
        // It answers its own caller, who asked before the close, with what it read.
        expect(await inFlight).toMatchObject({ origin: 'fresh', settings: { maintenance_mode: false, maintenance_message: 'Before the close.' } });
        h.mode = 'ok';
        expect(await p.phase()).toBe('closed');
        p.expire();
        h.mode = 'fail';
        expect(await p.phase()).toBe('closed');
    });

    it('the one-key writer too', async () => {
        const p = await newProcess();
        expect(await p.phase()).toBe('none');
        p.expire();
        h.mode = 'deferred';
        const inFlight = p.platform.getPlatformSettings();
        await p.platform.updatePlatformSetting('maintenance_mode', true);
        answerDeferred();
        await inFlight;
        h.mode = 'ok';
        expect(await p.phase()).toBe('closed');
    });

    it('Open up: the older answer does not put the close back', async () => {
        h.rows = [{ key: 'maintenance_mode', value: true }];
        const p = await newProcess();
        expect(await p.phase()).toBe('closed');
        p.expire();
        h.mode = 'deferred';
        const inFlight = p.platform.getPlatformSettings();
        await p.platform.writePlatformSettingsTogether({ maintenance_mode: false });
        answerDeferred();
        await inFlight;
        h.mode = 'ok';
        expect(await p.phase()).toBe('none');
        p.expire();
        h.mode = 'fail';
        expect(await p.phase()).toBe('none');
    });

    it('a read begun after the write caches as ever: the rule costs no extra reads', async () => {
        const p = await newProcess();
        await p.platform.writePlatformSettingsTogether(CLOSE);
        await p.phase();
        const reads = h.reads;
        expect(await p.phase()).toBe('closed');
        expect(h.reads).toBe(reads);
    });
});
