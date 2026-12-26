// The shape of an RSI citizen handle — ONE regex, both programs.
//
// lib/rsi.ts (the server's reader of the citizen page) imports this and re-exports it, so the
// handler that refuses a malformed handle and the wizard's HandleStep that greys CONTINUE out
// agree letter for letter. It lives apart from lib/rsi.ts because that module loads the
// structured logger (process.env at import) and cannot enter the browser bundle; this one has
// no imports at all.

/** RSI citizen handles are alphanumeric plus underscore and hyphen, and short. */
export const RSI_HANDLE_RE = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * Reject anything that is not shaped like a citizen handle BEFORE it reaches the
 * network or the database. Handles flow into `.ilike()` identity lookups, so a
 * value carrying LIKE metacharacters is a wildcard, not a name.
 */
export function isValidRsiHandle(raw: unknown): raw is string {
    return typeof raw === 'string' && RSI_HANDLE_RE.test(raw.trim());
}

/** The handle as it is checked, so as it is stored: trimmed, or null when it is not shaped like one. */
export function rsiHandleOf(raw: unknown): string | null {
    return isValidRsiHandle(raw) ? raw.trim() : null;
}

/** What a person may paste: `@MiraVaunt`, ` MiraVaunt `, or a profile URL — reduced to the bare handle. */
export function normaliseHandleInput(raw: string): string {
    let s = raw.trim();
    const url = s.match(/robertsspaceindustries\.com\/(?:en\/)?citizens\/([^/?#\s]+)/i);
    if (url) s = url[1];
    if (s.startsWith('@')) s = s.slice(1);
    return s.trim();
}
