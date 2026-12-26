import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * withCronLease fails OPEN (runs the job) when the lock layer is unavailable; that
 * behaviour must be preserved AND surfaced as a security_events signal so a
 * persistent lock outage is noticeable. Acquired / held paths emit no alert.
 */

const h = vi.hoisted(() => {
    let rpcImpl: (name: string, args: unknown) => Promise<unknown> = async () => ({ data: true, error: null });
    const securityAudit = vi.fn();
    return {
        securityAudit,
        supabase: { rpc: (name: string, args: unknown) => rpcImpl(name, args) },
        setRpc: (fn: typeof rpcImpl) => { rpcImpl = fn; },
    };
});

vi.mock('../lib/db/common.js', () => ({ supabase: h.supabase }));
vi.mock('../lib/audit.js', () => ({ securityAudit: h.securityAudit }));
// The close's hold is tests/cronHoldDuringClose.test.ts; here the platform is open, and the audit under test is the lease's own.
vi.mock('../lib/db/platform.js', () => ({ getPlatformSettings: async () => ({}) }));

import { withCronLease } from '../lib/cronLock';

beforeEach(() => {
    h.securityAudit.mockClear();
    h.setRpc(async () => ({ data: true, error: null }));
});

describe('cron lease fail-open alerting', () => {
    it('runs fn AND emits a security audit when the lease RPC throws (fail-open)', async () => {
        h.setRpc(async () => { throw new Error('db down'); });
        const fn = vi.fn(async () => undefined);
        await withCronLease('billing_sync', 10, fn);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(h.securityAudit).toHaveBeenCalledTimes(1);
        expect(h.securityAudit.mock.calls[0][0]).toMatchObject({ event: 'cron.lease.fail_open', details: { jobName: 'billing_sync' } });
    });

    it('runs fn without alerting when the lease is acquired', async () => {
        const fn = vi.fn(async () => undefined);
        await withCronLease('job', 10, fn);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(h.securityAudit).not.toHaveBeenCalled();
    });

    it('skips fn when the lease is held by another worker (no alert)', async () => {
        h.setRpc(async () => ({ data: false, error: null }));
        const fn = vi.fn(async () => undefined);
        await withCronLease('job', 10, fn);
        expect(fn).not.toHaveBeenCalled();
        expect(h.securityAudit).not.toHaveBeenCalled();
    });
});
