// The safety copy an upgrade keeps, so that it can be undone, goes after about a month. The database decides whether it is time; the
// server only asks, once a day. Each ask takes away a part, so that no single one is long.
import { supabase } from '../supabaseServer.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'setup.safetyCopy' });
const DAYS = 30;
const DAY_MS = 86_400_000;
/** The database says no both to "not yet" and to "there is more", so it is asked this often a day. */
const PARTS = 15;

export async function dropOldSafetyCopy(): Promise<void> {
    const ask = (supabase as unknown as { rpc(f: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string } | null }> });
    for (let i = 0; i < PARTS; i += 1) {
        const { data, error } = await ask.rpc('drop_safety_copy', { p_older_than_days: DAYS });
        if (error) { log.warn('the old safety copy could not be asked about', { code: error.code ?? null }); return; }
        if (data === true) { log.info('the safety copy from the upgrade is a month old and has been removed'); return; }
    }
}

export function startSafetyCopySweep(): void {
    const go = () => { void dropOldSafetyCopy().catch((e: unknown) => log.warn('the old safety copy could not be asked about', { err: e })); };
    setTimeout(go, 600_000).unref();
    setInterval(go, DAY_MS).unref();
}
