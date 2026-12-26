/**
 * The words a dialog's `refusal` line says after a failed act: the server's own words when the
 * error carries them (a refusal is written for the member), the dialog's fallback otherwise.
 */
export function refusalWords(e: unknown, fallback: string): string {
    if (!(e instanceof Error) || !e.message.trim() || isTransportFailure(e.message)) return fallback;
    return e.message;
}

/**
 * A failure of the wire, not a refusal: the API client's own diagnostic for a reply that was not the server's JSON (a proxy's
 * 502/504/524, a plain-text rate limit), or the browser's for a dropped connection. Those words are for a log, never a member.
 */
export function isTransportFailure(message: string): boolean {
    const m = message.trim();
    return /^RPC action \S+ failed: HTTP \d{3}/.test(m) || /^Failed to fetch$/i.test(m) || /^NetworkError\b/.test(m) || /^Load failed$/i.test(m);
}
