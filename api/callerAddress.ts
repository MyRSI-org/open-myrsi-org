// The caller's network address for the one handler that counts by it: the claim code's per-address bound. The dispatcher
// (api/services.ts) runs each handler inside a scope holding the address it already resolved (lib/clientIp.ts getClientIp, the
// trusted edge's header), so the address is never a payload value a caller could choose.
//
// A handler's awaits keep it, a concurrent request has its own. Outside a scope (a test, the bot door), or when getClientIp could
// not tell ('unknown', which every limiter fails open on: one shared key would let one caller lock everyone it shares it with),
// there is no address and nothing is counted.

import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<{ address: string | null }>();

/** getClientIp's answer when nothing identifies the caller. */
const UNKNOWN_ADDRESS = 'unknown';

/** Run one handler with the address the dispatcher resolved (none: an empty, missing or unknown value). */
export function runWithCallerAddress<T>(address: string | null | undefined, fn: () => T | Promise<T>): Promise<T> {
    const known = typeof address === 'string' && address.trim() !== '' && address.trim() !== UNKNOWN_ADDRESS ? address.trim() : null;
    return store.run({ address: known }, async () => await fn());
}

/** The address of the action being handled, or null when none was resolved. */
export function callerAddress(): string | null {
    return store.getStore()?.address ?? null;
}
