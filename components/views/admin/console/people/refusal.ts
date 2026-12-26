/**
 * A refused write, in words ("every server write answers its refusals in words on screen"). apiService keeps the
 * server's JSON body on the error it throws (`body`, `code`); the message on the Error itself carries a "(ref: …)"
 * suffix for support, so the body's own message is read first. A refusal with a code the page knows (STALE_PREVIEW,
 * ZERO_HOLDER, MEMBER_CAP_EXCEEDED) is turned into the page's own sentence by the caller.
 */
export type Refused = Error & { code?: string; status?: number; body?: Record<string, unknown> };

/** STALE_PREVIEW in the console's words: from the save's 409, or seen first in a preview of a set that moved (the roles editor and Finances' Who sees the money). */
export const SET_CHANGED_WORDS = 'This permission set changed while you were editing. Load it again to see the change, then make yours.';

export function refusalCode(err: unknown): string | null {
    const code = (err as Refused | null)?.code;
    return typeof code === 'string' && code ? code : null;
}

export function refusalBody(err: unknown): Record<string, unknown> | null {
    const body = (err as Refused | null)?.body;
    return body && typeof body === 'object' ? body : null;
}

/**
 * The server's sentence, else `fallback`. Only the JSON body the dispatcher answered is read: its `message` is the
 * refusal's own words (or, for an opaque failure, its generic sentence). An Error with no body — the network down, a
 * proxy's HTML page, a client-side throw — is not a sentence meant for the reader, so the page says its own.
 */
export function refusalWords(err: unknown, fallback: string): string {
    const fromBody = refusalBody(err)?.message;
    return typeof fromBody === 'string' && fromBody.trim() ? fromBody.trim() : fallback;
}

/**
 * The member cap's refusal (promote): the server's message carries `MEMBER_CAP_EXCEEDED` and a JSON tail
 * `{ currentCount, limit, … }`. Said as a fact — never a tier, never an upgrade prompt.
 */
export function memberCapWords(err: unknown): string | null {
    const text = err instanceof Error ? err.message : '';
    if (!text.includes('MEMBER_CAP_EXCEEDED')) return null;
    try {
        const info = JSON.parse(text.substring(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { currentCount?: unknown; limit?: unknown };
        if (typeof info.currentCount === 'number' && typeof info.limit === 'number') {
            return `Your org is at its member capacity: ${info.currentCount} of ${info.limit} members. Free a seat first.`;
        }
    } catch {
        // fall through to the sentence without numbers
    }
    return 'Your org is at its member capacity. Free a seat first.';
}
