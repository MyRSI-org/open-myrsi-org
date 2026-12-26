// The platform's Discord ban list, as every door asks it on every request beside the org ban (lib/live/admit.ts): held in
// this process and read again at most once in 30 s, so a request costs no statement of its own. A read that fails keeps the
// list last read for two minutes, then refuses (the callers answer a retryable fault, never "not banned"). Placing or
// lifting a ban here is applied to the list held and spends its freshness (lib/db/system.ts), so the change holds at once
// even when the read after it fails, and placing one ends the person's sessions itself (lib/db/platformBans.ts):
// this is what stands when a session was signed in the same second, or on another server. The sign-in reads the row itself.
// tests/setup.ts answers "nobody" here in every suite; a suite about it unmocks it (tests/platformBanList.test.ts).
import { supabase } from './common.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.platformBanList' });

const FRESH_MS = 30_000;
const KEPT_MS = 120_000;
const PAGE = 1000;
const MAX_PAGES = 100;

let held: { ids: ReadonlySet<string>; at: number } | null = null;
let reading: Promise<ReadonlySet<string>> | null = null;
let generation = 0;

async function readAll(): Promise<ReadonlySet<string>> {
    const ids = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await supabase.from('platform_banned_discord_ids')
            .select('discord_id').order('id', { ascending: true }).range(page * PAGE, (page + 1) * PAGE - 1);
        if (error) throw new Error(`platform bans: ${error.code ?? 'read failed'}`);
        for (const row of data ?? []) ids.add(String(row.discord_id));
        if ((data ?? []).length < PAGE) return ids;
    }
    throw new Error('platform bans: more than this can hold');
}

function read(): Promise<ReadonlySet<string>> {
    if (reading) return reading;
    const mine = generation;
    const run = readAll().then((ids) => {
        // A ban placed or lifted while this ran: what it read is not kept.
        if (mine === generation) held = { ids, at: Date.now() };
        return ids;
    }).finally(() => { if (reading === run) reading = null; });
    reading = run;
    return run;
}

/** Whether the platform bans this Discord account. Throws when it could not be told; an account with no Discord id is none. */
export async function platformBanned(discordId: string | null | undefined): Promise<boolean> {
    if (!discordId) return false;
    const age = held ? Date.now() - held.at : Infinity;
    if (held && age < KEPT_MS) {
        if (age >= FRESH_MS) read().catch((e: unknown) => { log.warn('the platform bans could not be read again', { err: e }); });
        return held.ids.has(discordId);
    }
    return (await read()).has(discordId);
}

/**
 * A ban was placed or lifted here. A read already out is not kept. The list held stays the fallback, with the change applied
 * (a placed id added, a lifted one removed) and its freshness spent, so the next question reads it again behind the answer
 * and a read that fails still answers from it for what is left of its two minutes. Only a list never read refuses.
 */
export function forgetPlatformBans(change: { placed?: readonly string[]; lifted?: readonly string[] } = {}): void {
    generation++;
    reading = null;
    if (!held) return;
    const ids = new Set(held.ids);
    for (const id of change.placed ?? []) ids.add(String(id));
    for (const id of change.lifted ?? []) ids.delete(String(id));
    held = { ids, at: Math.min(held.at, Date.now() - FRESH_MS) };
}

/** Tests only: nothing held, nothing out. */
export function _resetPlatformBanList(): void {
    generation++;
    held = null;
    reading = null;
}
