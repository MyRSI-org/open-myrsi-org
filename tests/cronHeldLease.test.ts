// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// holdCronLease: acquire, then renew by a conditional update on this worker's id and an unexpired locked_until; fails CLOSED. The lease
// row an in-memory cron_locks with the acquire function's own rule (steal only an expired lease).
// =============================================================================

const h = vi.hoisted(() => ({
    row: null as null | { job_name: string; worker_id: string; locked_until: string; locked_at: string; updated_at: string },
    nowIso: '2026-11-17T10:00:00.000Z',
    updateError: false,
    rpcError: false,
    rpcCalls: [] as string[],
}));

vi.mock('../lib/db/common', () => {
    const from = () => {
        const preds: Array<(r: Record<string, string>) => boolean> = [];
        let patch: Record<string, string> = {};
        const b: any = {
            update: (p: Record<string, string>) => { patch = p; return b; },
            eq: (k: string, v: string) => { preds.push((r) => r[k] === v); return b; },
            gt: (k: string, v: string) => { preds.push((r) => r[k] > v); return b; },
            select: () => {
                if (h.updateError) return Promise.resolve({ data: null, error: { code: '57014' } });
                const row = h.row as Record<string, string> | null;
                const hit = row && preds.every((p) => p(row)) ? [row] : [];
                for (const r of hit) Object.assign(r, patch);
                return Promise.resolve({ data: hit.map((r) => ({ job_name: r.job_name })), error: null });
            },
        };
        return b;
    };
    const rpc = async (name: string, args: { p_job_name: string; p_worker_id: string; p_hold_seconds?: number }) => {
        h.rpcCalls.push(name);
        if (h.rpcError) return { data: null, error: { code: '08006' } };
        if (name === 'try_acquire_cron_lock') {
            if (h.row && h.row.locked_until >= h.nowIso) return { data: h.row.worker_id === args.p_worker_id ? null : false, error: null };
            const until = new Date(Date.parse(h.nowIso) + (args.p_hold_seconds ?? 0) * 1000).toISOString();
            h.row = { job_name: args.p_job_name, worker_id: args.p_worker_id, locked_until: until, locked_at: h.nowIso, updated_at: h.nowIso };
            return { data: true, error: null };
        }
        if (name === 'release_cron_lock' && h.row?.worker_id === args.p_worker_id) { h.row.locked_until = h.nowIso; h.row.updated_at = h.nowIso; }
        return { data: null, error: null };
    };
    return { supabase: { from, rpc } };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));
vi.mock('../lib/db/platform', () => ({ getPlatformSettings: async () => ({}), claimHeldJobs: async () => [] }));

const { holdCronLease, releaseCronLease } = await import('../lib/cronLock');
const NOW = Date.parse('2026-11-17T10:00:00.000Z');

beforeEach(() => {
    h.row = null;
    h.nowIso = new Date(NOW).toISOString();
    h.updateError = false;
    h.rpcError = false;
    h.rpcCalls = [];
});

describe('holdCronLease', () => {
    it('acquires a free lease, then renews it each tick without stealing or re-acquiring', async () => {
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(true);
        expect(h.rpcCalls).toEqual(['try_acquire_cron_lock']);
        h.nowIso = new Date(NOW + 60_000).toISOString();
        expect(await holdCronLease('discord_gateway', 90, NOW + 60_000)).toBe(true);
        expect(h.rpcCalls).toEqual(['try_acquire_cron_lock']);
        expect(h.row?.locked_until).toBe(new Date(NOW + 150_000).toISOString());
        expect(h.row?.locked_at).toBe(new Date(NOW + 60_000).toISOString());
    });

    it("another worker's live lease is neither renewed nor taken", async () => {
        h.row = { job_name: 'discord_gateway', worker_id: 'someone-else:1', locked_until: new Date(NOW + 30_000).toISOString(), locked_at: h.nowIso, updated_at: h.nowIso };
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(false);
        expect(h.row.worker_id).toBe('someone-else:1');
        expect(h.row.locked_until).toBe(new Date(NOW + 30_000).toISOString());
    });

    it('our own lease that ran out and was taken is not renewed', async () => {
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(true);
        const later = NOW + 120_000;
        h.nowIso = new Date(later).toISOString();
        h.row = { job_name: 'discord_gateway', worker_id: 'someone-else:1', locked_until: new Date(later + 60_000).toISOString(), locked_at: h.nowIso, updated_at: h.nowIso };
        expect(await holdCronLease('discord_gateway', 90, later)).toBe(false);
        expect(h.row.worker_id).toBe('someone-else:1');
    });

    it('our own lease that ran out is not renewed by the conditional update', async () => {
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(true);
        const ownWorker = h.row!.worker_id;
        const later = NOW + 100_000;
        h.nowIso = new Date(later).toISOString();
        h.rpcError = true; // so only the renewal can answer true
        expect(await holdCronLease('discord_gateway', 90, later)).toBe(false);
        expect(h.row!.worker_id).toBe(ownWorker);
        expect(h.row!.locked_until).toBe(new Date(NOW + 90_000).toISOString());
    });

    it('fails CLOSED: an error on the renewal or on the acquire answers false', async () => {
        h.updateError = true;
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(false);
        h.updateError = false;
        h.rpcError = true;
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(false);
    });

    it('release gives it back at once, so the next worker takes it on its first tick; a failed release never throws', async () => {
        expect(await holdCronLease('discord_gateway', 90, NOW)).toBe(true);
        await releaseCronLease('discord_gateway');
        h.rpcError = true;
        await expect(releaseCronLease('discord_gateway')).resolves.toBeUndefined();
        h.rpcError = false;
        h.nowIso = new Date(NOW + 1).toISOString();
        h.row!.worker_id = 'gone:1';
        expect(await holdCronLease('discord_gateway', 90, NOW + 1)).toBe(true);
    });
});
