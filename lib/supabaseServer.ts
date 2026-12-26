
import { createClient } from '@supabase/supabase-js';
import { Agent } from 'undici';
import { log as baseLog } from './log.js';
import { readsFailFast } from './fastFailReads.js';

const log = baseLog.child({ module: 'lib.supabaseServer' });

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
    throw new Error("Supabase environment variables SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set.");
}

/**
 * The server key's FORMAT, never its value: `secret` for a new-format `sb_secret_…` key, `legacy` for an old `eyJ…`
 * JWT key, `unknown` for anything else.
 */
export function serverKeyFormat(key: string): 'secret' | 'legacy' | 'unknown' {
    if (key.startsWith('sb_secret_')) return 'secret';
    if (key.startsWith('eyJ')) return 'legacy';
    return 'unknown';
}

log.info('supabase server key format', { format: serverKeyFormat(supabaseKey) });

// The keyless browser: no browser holds the publishable key, so nothing on the server reads this variable. Said once, at
// boot, while it is still set, never with its value.
if (process.env.SUPABASE_ANON_KEY) {
    log.warn('SUPABASE_ANON_KEY is set but nothing uses it: delete it from the environment');
}

// Custom HTTP agent with connection pooling to prevent connection exhaustion
// under concurrent Supabase queries (default undici limits are too low).
//
// WHY undici IS A DECLARED DEPENDENCY (package.json, "undici": "^7.29.1"): this Agent goes to Node's own fetch as its
// `dispatcher`, and the fetch of Node 24 is undici 7. A test tool that wants undici 8 brings its own copy.
//
// THE SOCKETS ARE KEPT. Two rules.
//   - A HEAD is sent with `reset: false`. undici closes the socket after every HEAD by default (a guard against a server
//     that sends a body with one), so each exact count cost a DNS lookup, a TCP and a TLS handshake: eight a signed-in
//     boot. With it, a HEAD whose answer says `Connection: keep-alive` (or carries a length under HTTP/1.1) gives its
//     socket back; any other is closed as before, so a server that will not keep it loses nothing. Bytes a server sends
//     after a HEAD that arrive before the socket is used again are read and close it (undici's idle check,
//     GHSA-35p6-xmwp-9g52). Bytes that arrive only after the next request has gone out are not caught by that check: the
//     rule rests on the server sending no body with a HEAD, as HTTP requires. If Supabase's edge proves not to keep it, the
//     second form is a GET with `limit=0` inside customFetch, its body drained. Written down, not built.
//   - The idle time is over a minute, so the cron's own reads (one a minute) keep the pool warm through a quiet hour.
const fetchAgent = new Agent({
    keepAliveTimeout: 90_000,
    keepAliveMaxTimeout: 120_000,
    connections: 50,
    pipelining: 1,
}).compose((dispatch) => (opts, handler) => dispatch(opts.method === 'HEAD' ? { ...opts, reset: false } : opts, handler));

const customFetch: typeof globalThis.fetch = (input, init) =>
    fetch(input, { ...init, dispatcher: fetchAgent } as any);

export const supabase = createClient(supabaseUrl, supabaseKey, {
    global: { fetch: customFetch },
});

// The client's `retry` setting, read by postgrest-js each time a query or a call is built (`from`, `rpc`, `schema`): off
// inside a fast-fail scope (lib/fastFailReads.ts), on (its default) everywhere else. tests/fastFailReads.test.ts holds it; a
// postgrest-js upgrade that stops reading it there turns that file red. A stand-in client without `rest` (a test's mock of
// createClient) skips it; the real client always has one.
const restClient = (supabase as unknown as { rest?: unknown }).rest;
if (restClient !== null && typeof restClient === 'object') {
    Object.defineProperty(restClient, 'retry', {
        get: () => !readsFailFast(),
        configurable: true,
    });
}

export const handleSupabaseError = ({ error, message }: { error: any, message: string }) => {
    if (error) {
        // The log carries PostgREST's error code alone, never its message, details or hint (they can hold row values, SQL and
        // constraint names: another service's words reach no log). The rethrown Error carries just the high-level
        // caller-provided message, so the dispatcher's 500 handler doesn't surface schema info to clients either. See
        // lib/errors.ts / api/services.ts for the full path.
        log.error(message, { code: typeof error?.code === 'string' ? error.code : null, kind: error instanceof Error ? error.name : typeof error });
        throw new Error(message);
    }
}
