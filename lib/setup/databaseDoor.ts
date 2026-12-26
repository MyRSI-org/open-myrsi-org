// The two functions setup.sql adds, and the only way the database file is run from here. They check the file themselves, run it whole
// or not at all, and are gone after a real run.
import { supabase } from '../supabaseServer.js';
import { withFastFailReads } from '../fastFailReads.js';
import { log as baseLog } from '../log.js';
import { DATABASE_FILE, setupText, type SetupKind } from './files.js';

const log = baseLog.child({ module: 'setup.database' });

/** Under the functions' own limit of 200,000, and small enough for any proxy on the way. */
const PIECE = 100_000;

type RpcError = { code?: string; message?: string };
type RpcAnswer = { data: unknown; error: RpcError | null; status?: number };
/** The two are not in the schema the app is typed on: they are there only until the run. */
const call = (fn: 'myrsi_setup_part' | 'myrsi_setup_run', args: Record<string, unknown>, ms: number): Promise<RpcAnswer> =>
    withFastFailReads(async () => (supabase as unknown as { rpc(f: string, a: Record<string, unknown>): { abortSignal(s: AbortSignal): PromiseLike<RpcAnswer> } })
        .rpc(fn, args).abortSignal(AbortSignal.timeout(ms)));

/** `refused`: the database's own plain words, nothing changed. `lost`: no answer came, so what happened has to be looked up. */
export type RunAnswer = { ok: true } | { ok: false; why: 'refused'; words: string } | { ok: false; why: 'lost' };

/** Longer than the function may take (300 s), so that the database's own answer comes first. */
const RUN_MS = 330_000;
const BUSY = 'It is already running. Give it a minute.';

const TOO_LONG = 'It took longer than five minutes, so the database stopped it. Nothing was changed. You can paste the file into the SQL editor yourself instead: the guide says how.';
const IN_USE = 'Something else is using the database. Stop the old version of MyRSI and anything else that uses this database, then try again. Nothing was changed.';
const UNEXPECTED = 'The database stopped with an error this page cannot explain. Nothing was changed. The reason is in the log of your server.';

/** Our own refusals are written for people and are shown as they are. Anything else is Postgres's, and goes to the log. */
function wordsOf(error: RpcError, kind: SetupKind): string {
    if (error.code === 'P0001' && error.message) return error.message;
    log.error('the database file did not run', { kind, code: error.code ?? null, said: String(error.message ?? '').slice(0, 500) });
    if (error.code === '57014') return TOO_LONG;
    if (error.code === '55P03' || error.code === '40P01') return IN_USE;
    return UNEXPECTED;
}

/** A verdict of the database's own. A broken connection (REST group 0, Postgres classes 08 and 57P) or no code at all is none: what happened is not known. */
const answered = (error: RpcError): boolean => typeof error.code === 'string' && /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(error.code) && !/^(?:PGRST0|08|57P)/.test(error.code);
const isMissing = (error: RpcError): boolean => error.code === 'PGRST202' || error.code === '42883';

/** Whether setup.sql has been run. `null`: could not tell. Asked for something that is no part of the setup, which it refuses. */
export async function doorAnswers(): Promise<boolean | null> {
    try {
        const { error } = await call('myrsi_setup_part', { p_kind: 'look', p_n: 0, p_body: '' }, 8_000);
        if (!error || error.code === 'P0001') return true;
        return isMissing(error) ? false : null;
    } catch {
        return null;
    }
}

/** Sends the file in pieces, from the first. */
export async function sendFile(kind: SetupKind): Promise<RunAnswer> {
    const text = setupText(DATABASE_FILE[kind]);
    for (let at = 0, n = 0; at < text.length; n += 1) {
        let end = Math.min(at + PIECE, text.length);
        // Never through the middle of a character that takes two.
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
        try {
            const { error } = await call('myrsi_setup_part', { p_kind: kind, p_n: n, p_body: text.slice(at, end) }, 60_000);
            if (error) return answered(error) ? { ok: false, why: 'refused', words: wordsOf(error, kind) } : { ok: false, why: 'lost' };
        } catch {
            return { ok: false, why: 'lost' };
        }
        at = end;
    }
    return { ok: true };
}

/** Runs the file. A rehearsal puts everything back. */
export async function runFile(kind: SetupKind, rehearse: boolean): Promise<RunAnswer> {
    try {
        const { data, error } = await call('myrsi_setup_run', { p_kind: kind, p_rehearse: rehearse }, RUN_MS);
        if (!error) return data === (rehearse ? 'rehearsed' : 'done') ? { ok: true } : { ok: false, why: 'lost' };
        return answered(error) ? { ok: false, why: 'refused', words: wordsOf(error, kind) } : { ok: false, why: 'lost' };
    } catch {
        return { ok: false, why: 'lost' };
    }
}

/** Whether a run is still going, asked with a kind nothing was sent for: the lock is looked at before the file is. */
export async function runIsGoing(kind: SetupKind): Promise<boolean | null> {
    try {
        const { error } = await call('myrsi_setup_run', { p_kind: kind === 'install' ? 'upgrade' : 'install', p_rehearse: true }, 20_000);
        if (error?.code === 'P0001') return error.message === BUSY;
        return error && isMissing(error) ? false : null;
    } catch {
        return null;
    }
}
