// The six functions of import.sql, and the only way the server calls them. They take turns: a call that meets another is refused as
// busy by the database itself. What the database says for people is passed on; anything else is Postgres's, gets words of ours, and is
// a code in the log and nothing more.
import { withFastFailReads } from '../fastFailReads.js';
import { THE_ORG_ID } from '../installation.js';
import { log as baseLog } from '../log.js';
import { supabase } from '../supabaseServer.js';
import { WORDS } from './words.js';

const log = baseLog.child({ module: 'orgImport.database' });

type RpcError = { code?: string; message?: string; details?: string | null };
type RpcAnswer = { data: unknown; error: RpcError | null };
export type ImportCall = 'state' | 'put' | 'check' | 'run' | 'clear' | 'remove';

/** `gone`: the functions are not there. `refused`: a verdict, nothing was changed. `lost`: no answer came, so what happened has to be looked up. */
export type Answer = { is: 'done'; value: Record<string, unknown> } | { is: 'gone' } | { is: 'refused'; words: string; code: string } | { is: 'lost' };

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
/** The database stops a call after 300 s: its own answer comes first. */
const CALL_MS = 330_000;
/** PostgREST reads its picture of the database again after a paste and after the import. */
const RELOAD_MS = 15_000;

const ask = (fn: ImportCall, args: Record<string, unknown>): Promise<RpcAnswer> =>
    withFastFailReads(async () => (supabase as unknown as { rpc(f: string, a: Record<string, unknown>): { abortSignal(s: AbortSignal): PromiseLike<RpcAnswer> } })
        .rpc(`myrsi_import_${fn}`, args).abortSignal(AbortSignal.timeout(CALL_MS)));

const isMissing = (e: RpcError): boolean => e.code === 'PGRST202' || e.code === '42883';
const isReloading = (e: RpcError): boolean => e.code === 'PGRST002';
/** A broken connection (PostgREST's group 0, Postgres's 08 and 57P) or no code at all is no verdict. */
const isVerdict = (e: RpcError): boolean => typeof e.code === 'string' && /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(e.code) && !/^(?:PGRST0|08|57P)/.test(e.code);

/** What a database error means to whoever pressed. `code` is for the page and for tests. */
export function refusalOf(fn: ImportCall, e: RpcError): { words: string; code: string } {
    const why = String(e.details ?? '');
    if (e.code === 'P0001' && e.message) {
        // The detail names a table, a column or a rule, never a value.
        log.info('the import refused', { call: fn, why: why.slice(0, 300) });
        // The seals and their order hold, so the database has fewer parts than the page has sent: started over elsewhere, or a day ago.
        if (fn === 'put' && why === 'file:order') return { words: WORDS.parts, code: 'IMPORT_PARTS' };
        return { words: e.message, code: `IMPORT_${(why.split(':')[0] || 'refused').toUpperCase().replace(/[^A-Z_]/g, '')}` };
    }
    log.error('the import met an error of the database', { call: fn, code: e.code ?? null });
    if (e.code === '55P03' || e.code === '40P01') return { words: WORDS.writing, code: 'IMPORT_WRITING' };
    if (e.code === '57014') return { words: WORDS.tooLong, code: 'IMPORT_TOO_LONG' };
    if (e.code === '22P05' || e.code === '22021') return { words: WORDS.text, code: 'IMPORT_TEXT' };
    if (e.code === '53100' || e.code === '25006') return { words: WORDS.full, code: 'IMPORT_FULL' };
    return { words: WORDS.unexpected, code: 'IMPORT_UNEXPECTED' };
}

/** Whether this process has seen the functions: then "not there" may be PostgREST reading again, and is asked once more. */
let seen = false;

async function call(fn: ImportCall, args: Record<string, unknown>, patient: boolean): Promise<Answer> {
    const until = Date.now() + RELOAD_MS;
    for (let busy = 0; ; ) {
        let error: RpcError | null, data: unknown;
        try { ({ data, error } = await ask(fn, args)); } catch { return { is: 'lost' }; }
        if (!error) {
            if (data === null || typeof data !== 'object') return { is: 'lost' };
            const value = data as Record<string, unknown>;
            seen = value.gone !== true && value.done !== true;
            return value.gone === true ? { is: 'gone' } : { is: 'done', value };
        }
        if ((isReloading(error) || (isMissing(error) && (patient || seen))) && Date.now() < until) { await pause(500); continue; }
        if (isReloading(error)) return { is: 'refused', words: WORDS.reloading, code: 'IMPORT_RELOADING' };
        if (isMissing(error)) { seen = false; return { is: 'gone' }; }
        if (error.code === 'P0001' && error.details === 'busy' && busy < 5) { busy += 1; await pause(600); continue; }
        return isVerdict(error) ? { is: 'refused', ...refusalOf(fn, error) } : { is: 'lost' };
    }
}

let last: Promise<unknown> = Promise.resolve();
/** One call, after those before it. `patient`: the text has just been pasted, so "not there" is asked again for some seconds. */
export function importCall(fn: ImportCall, args: Record<string, unknown> = {}, patient = false): Promise<Answer> {
    const mine = last.then(() => call(fn, args, patient));
    last = mine.catch(() => undefined);
    return mine;
}

/** The mark the import's own transaction writes: there is one exactly when an org came in. Throws when it could not be read. */
export async function importedMark(): Promise<Record<string, unknown> | null> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', 'imported_org').maybeSingle();
    if (error) throw Object.assign(new Error('the mark of an import could not be read'), { code: error.code });
    const v: unknown = data?.value;
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}
