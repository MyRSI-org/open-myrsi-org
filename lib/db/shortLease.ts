// One holder at a time for a short read-then-write that has no single statement of its own, across servers
// (try_acquire_cron_lock, atomic, as the free-org claim and a Stripe event's hold). Fails CLOSED: a hold that could not be
// asked for is not a hold. A crash leaves it to run out.
import { randomUUID } from 'node:crypto';
import { supabase } from './common.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.shortLease' });

export type ShortLeaseAnswer<T> = { held: true; value: T } | { held: false; why: 'busy' | 'unavailable' };

/** Runs `work` while this key is held by nobody else; asks `tries` times, `waitMs` apart, while another has it. */
export async function withShortLease<T>(
    key: string, work: () => Promise<T>, opts: { holdSeconds?: number; tries?: number; waitMs?: number } = {},
): Promise<ShortLeaseAnswer<T>> {
    const { holdSeconds = 20, tries = 1, waitMs = 150 } = opts;
    const holder = randomUUID();
    let acquired = false;
    for (let i = 0; i < tries && !acquired; i++) {
        if (i > 0) await new Promise((r) => { setTimeout(r, waitMs); });
        try {
            const { data, error } = await supabase.rpc('try_acquire_cron_lock', { p_job_name: key, p_worker_id: holder, p_hold_seconds: holdSeconds });
            if (error) throw error;
            acquired = data === true;
        } catch (e) {
            log.warn('a short lease could not be asked for', { kind: key.split(':')[0], code: (e as { code?: unknown })?.code ?? null });
            return { held: false, why: 'unavailable' };
        }
    }
    if (!acquired) return { held: false, why: 'busy' };
    try {
        return { held: true, value: await work() };
    } finally {
        try {
            const { error } = await supabase.from('cron_locks').delete().eq('job_name', key).eq('worker_id', holder);
            if (error) log.warn('a short lease was not let go (it runs out by itself)', { kind: key.split(':')[0], code: error.code });
        } catch (e) {
            log.warn('a short lease was not let go (it runs out by itself)', { kind: key.split(':')[0], err: e });
        }
    }
}
