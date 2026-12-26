/**
 * A failed operation RPC in the words to show (client side).
 *
 * The server's refusals come two ways. A RenderableDenial (409) carries a `code` and the sentence the
 * member should read ("That seat was just taken.", "Not ready to publish: no comms net.") plus its data
 * at the top level of the body (`missing` for OP_NOT_RUNNABLE); that sentence is shown as written,
 * without the "(ref: …)" the transport appends. Anything else (an authorization refusal, a fault) keeps
 * its reference so it can be quoted.
 */
import type { OperationChecklistKey } from './checklist.js';

export interface OpRefusal {
    /** The server's code (SEAT_FULL, OP_NOT_RUNNABLE, …), or null for a refusal that carries none. */
    code: string | null;
    message: string;
    /** OP_NOT_RUNNABLE only: the checklist lines missing, in order. */
    missing: OperationChecklistKey[];
}

const CHECKLIST_KEYS: readonly string[] = ['start', 'mission', 'seat', 'comms', 'payout'];

export function opRefusalOf(e: unknown, fallback = 'That did not go through. Try again.'): OpRefusal {
    const err = (e && typeof e === 'object' ? e : {}) as { code?: unknown; body?: { message?: unknown; missing?: unknown } };
    const code = typeof err.code === 'string' && err.code ? err.code : null;
    const bodyMessage = typeof err.body?.message === 'string' && err.body.message ? err.body.message : null;
    const missing = Array.isArray(err.body?.missing)
        ? (err.body.missing as unknown[]).filter((k): k is OperationChecklistKey => typeof k === 'string' && CHECKLIST_KEYS.includes(k))
        : [];
    if (code && bodyMessage) return { code, message: bodyMessage, missing };
    const message = e instanceof Error && e.message ? e.message : fallback;
    return { code, message, missing };
}

const GONE_WORDS = /not found or access denied/i;

/** The one refusal of an operation the caller may not read: there is none, it is another org's, or an invitation to it is not accepted. */
export const isOperationGone = (e: unknown): boolean => GONE_WORDS.test(opRefusalOf(e).message);
