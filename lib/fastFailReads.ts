// Reads that fail fast. postgrest-js retries a GET or HEAD that meets a network error or a 503/520 three times (1 s, 2 s, 4 s),
// so on a dead database a read takes about 7 s to fail. The boot, the sign-in check and the cron job locks read inside this
// scope and get one attempt, then say so in words; every other read retries as before. lib/supabaseServer.ts reads
// `readsFailFast()` each time a query is built (the client's `retry` setting), so a scope covers every read built inside it, in
// this request or job alone. Imports nothing, so a test that stands in for the client keeps it.

import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<{ failFast: boolean }>();

/** Runs `fn` with every database read it builds answered on its first attempt (no retry). */
export function withFastFailReads<T>(fn: () => Promise<T>): Promise<T> {
    return scope.run({ failFast: true }, fn);
}

/** Inside a scope: the reads built from here on retry as everywhere else (a scope's part that is exempt, named where it is called). */
export function retryReadsFromHere(): void {
    const store = scope.getStore();
    if (store) store.failFast = false;
}

/** Whether a read built now fails fast. */
export function readsFailFast(): boolean {
    return scope.getStore()?.failFast === true;
}
