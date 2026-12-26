// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { storedWindow } from './fixtures/maintenanceDispatcher';
import { capturedCutSignals } from './helpers/commsCutCapture';

// =============================================================================
// A maintenance close that comes by the clock ends every voice join once, as Close now does. Close now sends
// signalEverySessionEnded itself; a window whose close_at simply passed sent nothing, so members kept their nets through the
// close. The minute tick in the close (catchUpHeldJobs, the real one) now asks endVoiceAtClockClose: the window's close_at as the
// moment, once a window across servers (a hold `voice-close:<id>` never let go), nothing for Close now or a bare close, and a hold
// that could not be asked for is asked again next minute.
// =============================================================================

const h = vi.hoisted(() => ({
    settings: new Map<string, unknown>(),
    locks: new Map<string, { worker: string; hold: number }>(),
    rpcFails: false,
}));

vi.mock('../lib/supabaseServer', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    supabase: {
        from: (table: string) => {
            if (table !== 'platform_settings') throw new Error(`unexpected table ${table}`);
            return { select: () => Promise.resolve({ data: [...h.settings].map(([key, value]) => ({ key, value })), error: null }) };
        },
        rpc: async (fn: string, args: { p_job_name: string; p_worker_id: string; p_hold_seconds: number }) => {
            if (h.rpcFails) return { data: null, error: { code: '08006', message: 'down' } };
            if (fn !== 'try_acquire_cron_lock') return { data: null, error: null };
            if (h.locks.has(args.p_job_name)) return { data: false, error: null };
            h.locks.set(args.p_job_name, { worker: args.p_worker_id, hold: args.p_hold_seconds });
            return { data: true, error: null };
        },
    },
}));
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: vi.fn() }));

const { catchUpHeldJobs, endVoiceAtClockClose, _resetClockCloseVoiceForTests } = await import('../lib/cronLock');
const { cache } = await import('../lib/cache');

const fired = () => capturedCutSignals().filter((s) => s.kind === 'every');

beforeEach(() => {
    h.settings.clear();
    h.locks.clear();
    h.rpcFails = false;
    cache.clear();
    _resetClockCloseVoiceForTests();
});

describe('a close by the clock ends every voice join once', () => {
    it('the minute tick in the close fires it at the window\'s close_at, once, and another server asks no more', async () => {
        const window = storedWindow('closed');
        h.settings.set('maintenance_window', window);
        expect(await catchUpHeldJobs(() => undefined)).toEqual([]);
        expect(fired()).toEqual([{ kind: 'every', at: window.close_at }]);
        // Held for the window's span plus an hour, under the window's id, never the job strip's names.
        expect([...h.locks.keys()]).toEqual(['voice-close:win-1']);
        expect(h.locks.get('voice-close:win-1')!.hold).toBeGreaterThan(3600);
        // The next minute here, and another server (or a restart) finding the hold taken: nothing more.
        await catchUpHeldJobs(() => undefined);
        _resetClockCloseVoiceForTests();
        expect(await endVoiceAtClockClose({ maintenance_window: window }, Date.now())).toBe(false);
        expect(fired()).toHaveLength(1);
    });

    it('Close now (it ends them itself), a bare close, a window not closed yet and open: nothing', async () => {
        const now = Date.now();
        expect(await endVoiceAtClockClose({ maintenance_window: storedWindow('closed', { closed_at: new Date(now - 60_000).toISOString() }) }, now)).toBe(false);
        expect(await endVoiceAtClockClose({ maintenance_mode: true }, now)).toBe(false);
        expect(await endVoiceAtClockClose({ maintenance_mode: true, maintenance_window: storedWindow('paused') }, now)).toBe(false);
        expect(await endVoiceAtClockClose({ maintenance_window: storedWindow('paused') }, now)).toBe(false);
        expect(await endVoiceAtClockClose({ maintenance_window: storedWindow('announced') }, now)).toBe(false);
        expect(await endVoiceAtClockClose({}, now)).toBe(false);
        expect(fired()).toEqual([]);
        expect(h.locks.size).toBe(0);
    });

    it('a hold that cannot be asked for fires nothing, and the next minute asks again', async () => {
        const window = storedWindow('closed');
        h.rpcFails = true;
        expect(await endVoiceAtClockClose({ maintenance_window: window }, Date.now())).toBe(false);
        expect(fired()).toEqual([]);
        h.rpcFails = false;
        expect(await endVoiceAtClockClose({ maintenance_window: window }, Date.now())).toBe(true);
        expect(fired()).toEqual([{ kind: 'every', at: window.close_at }]);
    });
});
