/**
 * The Operations rework: joining needs no seat. Pure: the server (lib/db/opIntents.ts, the detail read) and
 * the client read the same words.
 *
 *   in      on the roster (operation_participants, RSVP Accepted). No seat needed; a seat still puts
 *           you on the roster. Paid, on the record and told when the operation goes live. maybe
 *           an operation_intents row: never a roster row — never paid, never on the record, never
 *           a seat. cant the same, said the other way.
 *
 * The roster row wins: a member with a roster row is "in" whatever an intents row says (a seat taken
 * puts you on the roster first and clears the answer after).
 */

export const OPERATION_INTENTS = Object.freeze(['in', 'maybe', 'cant'] as const);
export type OperationIntent = typeof OPERATION_INTENTS[number];

/** The two answers stored in operation_intents (021's operation_intents_intent_check, the same two). */
export const STORED_OPERATION_INTENTS = Object.freeze(['maybe', 'cant'] as const);
export type StoredOperationIntent = typeof STORED_OPERATION_INTENTS[number];

export const isOperationIntent = (v: unknown): v is OperationIntent =>
    typeof v === 'string' && (OPERATION_INTENTS as readonly string[]).includes(v);
export const isStoredOperationIntent = (v: unknown): v is StoredOperationIntent =>
    typeof v === 'string' && (STORED_OPERATION_INTENTS as readonly string[]).includes(v);

/** The member's words for each answer (the intent bar, the roster counts). */
export const OPERATION_INTENT_WORDS: Readonly<Record<OperationIntent, string>> = Object.freeze({
    in: "I'm in",
    maybe: 'Maybe',
    cant: "Can't",
});

/** "Role I'd like" (the v15 role request returns on "I'm in"): plain text, at most this many characters. */
export const ROLE_REQUEST_MAX = 60;

/** The refusals and confirmations the intent path says, in one place for the server and the client. */
export const INTENT_WORDS = Object.freeze({
    unknown: "Pick I'm in, Maybe or Can't.",
    roleTooLong: `Keep the role to ${ROLE_REQUEST_MAX} characters.`,
    full: 'This operation has no room left.',
    /** Live, a rostered member says "Can't make it" by standing down from their seat; the roster keeps them. */
    liveStandDown: "You're on this operation's record now. Stand down from your seat instead.",
});

/** A member's answer: the roster row first (it is "in"), else the stored answer, else none. */
export function intentOf(onRoster: boolean, stored: string | null | undefined): OperationIntent | null {
    if (onRoster) return 'in';
    return isStoredOperationIntent(stored) ? stored : null;
}

/** "12 in · 4 maybe · 2 can't" — the counts every viewer of the operation sees. */
export interface OperationIntentCounts {
    in: number;
    maybe: number;
    cant: number;
}

/** A role request off the wire: trimmed text up to ROLE_REQUEST_MAX, '' / absent = none; longer is refused (null). */
export function roleRequestOf(v: unknown): { ok: true; role: string | null } | { ok: false } {
    if (v === undefined || v === null) return { ok: true, role: null };
    if (typeof v !== 'string') return { ok: false };
    // Control characters out, whitespace folded: a role is one short line.
    const clean = Array.from(v, (ch) => { const c = ch.charCodeAt(0); return c < 32 || c === 127 ? ' ' : ch; }).join('').replace(/\s+/g, ' ').trim();
    if (clean.length === 0) return { ok: true, role: null };
    if (clean.length > ROLE_REQUEST_MAX) return { ok: false };
    return { ok: true, role: clean };
}
