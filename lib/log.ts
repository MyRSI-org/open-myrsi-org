// Thin in-house structured logger. Emits one JSON line per log record to
// stdout (debug/info) or stderr (warn/error). No external dependency — the
// repo's hot paths are few enough that a 60-line wrapper around process.std*
// is preferable to pulling in pino/winston for this scope.
//
// Usage:
//   import { log } from './lib/log.js';
//   log.info('hello', { userId: 42 });
//   const reqLog = log.child({ requestId: 'abc123' });
//   reqLog.error('failed', { err: new Error('boom') });
//
// Levels respect LOG_LEVEL (default 'info'). 'silent' disables all output —
// useful for tests. Errors passed under `err` are serialized as
// { name, message, stack } rather than the empty `{}` JSON.stringify
// produces for Error instances.

export type Level = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVELS: Record<Level, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
    silent: 100,
};

function parseLevel(raw: string | undefined): number {
    if (!raw) return LEVELS.info;
    const norm = raw.toLowerCase() as Level;
    return LEVELS[norm] ?? LEVELS.info;
}

let minLevel = parseLevel(process.env.LOG_LEVEL);

// How many errors went to the log, for the health of the server: a number and a time, never what they said.
let errorCount = 0;
let lastErrorAt: number | null = null;
export const errorsSinceStart = (): { count: number; lastAt: number | null } => ({ count: errorCount, lastAt: lastErrorAt });

/** Re-read LOG_LEVEL from process.env. Exposed for tests that mutate env. */
export function refreshLogLevel(): void {
    minLevel = parseLevel(process.env.LOG_LEVEL);
}

export interface Logger {
    debug(msg: string, fields?: Record<string, unknown>): void;
    info(msg: string, fields?: Record<string, unknown>): void;
    warn(msg: string, fields?: Record<string, unknown>): void;
    error(msg: string, fields?: Record<string, unknown>): void;
    /** Return a new logger that includes `context` on every record. */
    child(context: Record<string, unknown>): Logger;
}

function serializeField(v: unknown): unknown {
    // Postgrest-js's PostgrestError is an Error carrying the database's words in its message, details and hint: its name and
    // code alone.
    if (v instanceof Error && ('details' in v || 'hint' in v)) {
        return { name: v.name, code: (v as { code?: unknown }).code };
    }
    // storage-js's StorageError carries the Storage service's words in its message: its name and status code alone.
    if (v instanceof Error && '__isStorageError' in v) {
        const s = v as { statusCode?: unknown; status?: unknown };
        return { name: v.name, code: s.statusCode ?? s.status ?? null };
    }
    // stripe-node's StripeError carries Stripe's words in its message (and its raw body): its type, code and status alone. auth-js's
    // AuthError carries the Auth service's words: its name, code and status alone.
    if (v instanceof Error && 'raw' in v && typeof (v as { type?: unknown }).type === 'string') {
        const s = v as unknown as { type: string; code?: unknown; statusCode?: unknown };
        return { name: v.name, type: s.type, code: s.code ?? null, statusCode: s.statusCode ?? null };
    }
    if (v instanceof Error && '__isAuthError' in v) {
        const a = v as { code?: unknown; status?: unknown };
        return { name: v.name, code: a.code ?? null, status: a.status ?? null };
    }
    if (v instanceof Error) {
        return { name: v.name, message: v.message, stack: v.stack };
    }
    // Defense-in-depth for the central log store: a raw Supabase/Postgrest or
    // node-pg error thrown via `throw error` is a PLAIN object (not an Error),
    // so it would otherwise be serialized whole — and its message, `details` and
    // `hint` can echo row values, SQL fragments, or constraint names. Reduce
    // anything error-shaped to its name and code (the code alone, never another
    // service's words). (Real Error instances are handled above; this only
    // catches the plain-object error shapes.)
    if (v !== null && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        const errorShaped = typeof o.message === 'string'
            && (typeof o.code === 'string' || 'details' in o || 'hint' in o);
        if (errorShaped) {
            return { name: o.name, code: o.code };
        }
    }
    return v;
}

/**
 * A Discord id (17 to 20 digits) never reaches a log line, whatever field, message or stack carried it. A line names the org
 * and the in-app numeric id instead; this is what holds the rule on a line nobody thought about.
 */
const DISCORD_ID_RE = /(?<![0-9A-Za-z])[0-9]{17,20}(?![0-9A-Za-z])/g;

/**
 * Every string a line carries, the message, a field, a stack or a string inside an object, is cut to this many characters and marked with its length.
 * A backstop: a log site that writes what a caller sent still bounds it itself.
 */
export const LOG_STRING_MAX = 4096;

function isDigitAt(s: string, i: number): boolean {
    const c = s.charCodeAt(i);
    return c >= 48 && c <= 57;
}

/** The string as a line carries it: cut to LOG_STRING_MAX first (a digit run the cut splits goes whole, so no part of an id stays), then no Discord id. */
function lineString(value: string): string {
    let head = value;
    if (value.length > LOG_STRING_MAX) {
        head = value.slice(0, LOG_STRING_MAX);
        // Scanned back from the end in a loop: a regex anchored at the end retries from every start, quadratic on a crafted head.
        if (isDigitAt(value, LOG_STRING_MAX)) {
            let end = LOG_STRING_MAX;
            while (end > 0 && isDigitAt(head, end - 1)) end--;
            head = head.slice(0, end);
        }
    }
    const clean = head.length >= 17 ? head.replace(DISCORD_ID_RE, '[discord id]') : head;
    return head === value ? clean : `${clean}...[cut, ${value.length} characters]`;
}

function lineValue(_key: string, value: unknown): unknown {
    return typeof value === 'string' ? lineString(value) : value;
}

function emit(level: Exclude<Level, 'silent'>, context: Record<string, unknown>, msg: string, fields?: Record<string, unknown>): void {
    if (LEVELS[level] < minLevel) return;
    const record: Record<string, unknown> = {
        ts: new Date().toISOString(),
        level,
        msg,
        ...context,
    };
    if (fields) {
        for (const k of Object.keys(fields)) {
            record[k] = serializeField(fields[k]);
        }
    }
    const line = JSON.stringify(record, lineValue) + '\n';
    if (level === 'error') { errorCount += 1; lastErrorAt = Date.now(); }
    if (level === 'warn' || level === 'error') process.stderr.write(line);
    else process.stdout.write(line);
}

function createLogger(context: Record<string, unknown>): Logger {
    return {
        debug: (msg, fields) => emit('debug', context, msg, fields),
        info: (msg, fields) => emit('info', context, msg, fields),
        warn: (msg, fields) => emit('warn', context, msg, fields),
        error: (msg, fields) => emit('error', context, msg, fields),
        child(more) {
            return createLogger({ ...context, ...more });
        },
    };
}

/** Root logger. Modules should `log.child({ module: 'name' })` rather than mutate this. */
export const log: Logger = createLogger({});
