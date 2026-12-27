// Whether a stranger with this Supabase project's public key could reach MyRSI's tables. The upgrade and a new install shut them. A backup
// put into a new project comes in open, unless it was shut first.
import { supabase } from './supabaseServer.js';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'openToVisitors' });

export const SHUT_LINES = 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated; REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated; REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM PUBLIC, anon, authenticated;';
export const OPEN_WORDS = `Anyone with your Supabase project's public key can read, change and delete this database. This happens when a backup is restored into a new project. Run this in Supabase, under SQL Editor: ${SHUT_LINES}`;

/** The words when it is open, null when it is shut. Throws when it could not be told. */
export async function openToVisitorsWords(): Promise<string | null> {
    const ask = supabase as unknown as { rpc(f: string): PromiseLike<{ data: unknown; error: { code?: string } | null }> };
    const { data, error } = await ask.rpc('open_to_visitors');
    if (error || typeof data !== 'boolean') throw new Error(`open_to_visitors did not answer (${error?.code ?? 'no code'})`);
    return data ? OPEN_WORDS : null;
}

/** Once at start, in the server's log. */
export async function warnIfOpenToVisitors(): Promise<void> {
    try {
        const words = await openToVisitorsWords();
        if (words !== null) log.error(words);
    } catch (e) { log.warn('whether the database is shut to visitors could not be told', { err: e }); }
}
