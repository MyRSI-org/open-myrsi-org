// Helpers for building PostgREST filter strings safely.
//
// Supabase's client parameterizes .eq/.ilike/.in/etc. automatically, but .or()
// and .filter() take a raw filter STRING. Any untrusted value interpolated
// into that string can break out of its intended condition and inject
// additional filter terms. These helpers assert that an ID value is the
// expected shape before it's stringified into a filter.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What PostgREST answers when it cannot embed what a statement names: the statement is at fault, never the rows. */
const CANNOT_EMBED: ReadonlySet<string> = new Set(['PGRST200', 'PGRST201', 'PGRST108', 'PGRST204', '42703', '42P01']);

/** Was this read refused for the embed it asked for (so the same facts are read in pieces), rather than failed? */
export const refusedEmbed = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && CANNOT_EMBED.has(String((error as { code?: unknown }).code ?? ''));

/** Whether this is a UUID in its usual form. */
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);

/** Return a UUID if it matches the canonical shape, otherwise throw. */
export function requireUuid(value: unknown, field = 'id'): string {
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
        throw new Error(`Invalid ${field}: not a UUID`);
    }
    return value;
}

/**
 * Return a positive-integer ID as a string if it's a safe integer, otherwise
 * throw. Rejects floats, NaN, Infinity, negatives, and numeric strings that
 * contain non-digit characters.
 */
export function requireIntId(value: unknown, field = 'id'): string {
    if (typeof value === 'number') {
        if (!Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
            throw new Error(`Invalid ${field}: not a non-negative safe integer`);
        }
        return String(value);
    }
    if (typeof value === 'string' && /^\d+$/.test(value)) {
        return value;
    }
    throw new Error(`Invalid ${field}: not an integer`);
}

/**
 * Escape a Stripe price ID (alphanumeric + underscore) for interpolation.
 * Stripe IDs have the shape `price_1AbC...` — alphanumerics only after the
 * prefix. Anything else is rejected.
 */
export function requireStripeId(value: unknown, field = 'priceId'): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_]{1,128}$/.test(value)) {
        throw new Error(`Invalid ${field}: not a Stripe identifier`);
    }
    return value;
}

/**
 * Assert an unknown value is a bounded array of primitive IDs. Throws on
 * non-array, empty, oversized, or non-primitive elements. Used at the top of
 * bulk admin handlers to prevent a malicious or buggy client from submitting
 * an unbounded id array and pinning the worker.
 */
export function assertIdArray(
    value: unknown,
    max: number,
    field = 'ids',
): (string | number)[] {
    if (!Array.isArray(value)) {
        throw new Error(`Invalid ${field}: not an array`);
    }
    if (value.length === 0) {
        throw new Error(`Invalid ${field}: empty array`);
    }
    if (value.length > max) {
        throw new Error(`Invalid ${field}: array too large (max ${max})`);
    }
    for (const v of value) {
        if (typeof v !== 'string' && typeof v !== 'number') {
            throw new Error(`Invalid ${field}: elements must be string or number`);
        }
    }
    return value as (string | number)[];
}

/**
 * Sanitize a free-text search term for safe interpolation into a PostgREST
 * `.or()` filter STRING (e.g. `name.ilike.%${term}%,col2.ilike.%${term}%`).
 * Unlike an `.ilike(col, value)` argument — which Supabase parameterizes — an
 * `.or()` argument is a RAW string, so a `,` or a `col.op.val` fragment in the
 * term injects additional disjuncts. Strip to an allowlist of [A-Za-z0-9 _-]
 * (which also removes the LIKE wildcard `%` and the filter metacharacters
 * `, . ( )`), trim, and length-cap. Mirrors the searchIntelReports sanitizer.
 * Returns '' when nothing usable remains — callers should then SKIP the `.or()`
 * rather than build a degenerate filter. Only for `.or()`/`.filter()` strings;
 * a value passed to `.ilike()` should keep the LIKE-wildcard escape instead.
 */
export function sanitizeOrSearchTerm(raw: unknown, maxLen = 100): string {
    return String(raw ?? '').replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, maxLen);
}

/**
 * Escape the LIKE metacharacters in a value passed as an `.ilike(col, value)` /
 * `.like(col, value)` ARGUMENT, so the value matches literally instead of as a
 * pattern. Supabase parameterizes that argument, so the `\` escapes reach
 * Postgres intact — this is NOT safe for a raw `.or()` filter string, which
 * needs sanitizeOrSearchTerm above.
 *
 * Four characters matter, and missing any one of them re-opens the hole:
 *   %   multi-character wildcard
 *   _   single-character wildcard (legal inside an RSI handle, so escaping it
 *       fixes correctness as well as safety)
 *   \   Postgres' default LIKE escape character
 *   *   PostgREST rewrites `*` to `%` before Postgres ever sees it, so an
 *       otherwise-perfect `%`/`_`/`\` escape still leaks a wildcard without it
 *
 * USE THIS FOR IDENTITY LOOKUPS. `.ilike(col, handle)` with unescaped input is
 * not "find the row with this handle" — a caller passing `%` matches EVERY row,
 * which is how a request-claim query became a cross-tenant write.
 *
 * For a substring search, wrap the result: `` `%${escapeLikePattern(q)}%` ``.
 */
export function escapeLikePattern(raw: unknown): string {
    return String(raw ?? '').replace(/[\\%_*]/g, m => `\\${m}`);
}

/**
 * A value inside a PostgREST logic tree (`.or()` / `and(...)`), double-quoted. Inside the quotes PostgREST reads the
 * reserved characters (comma, dot, colon, parentheses) as text; the two it still treats specially, the quote and the
 * backslash, are escaped with a backslash. So a typed value can never close its term or open another one.
 */
export function quoteFilterValue(raw: string): string {
    return `"${raw.replace(/[\\"]/g, (m) => `\\${m}`)}"`;
}

/**
 * A text array for `.contains()` / `.overlaps()`, as Postgres reads one: every element quoted, so a comma or a brace in it is
 * text and the word NULL is a word. The client joins an array it is handed unquoted: hand it this string wherever an element
 * came from a request.
 */
export function arrayLiteral(values: readonly string[]): string {
    return `{${values.map(quoteFilterValue).join(',')}}`;
}

const isAsciiPunctuation = (code: number): boolean =>
    (code >= 33 && code <= 47) || (code >= 58 && code <= 64) || (code >= 91 && code <= 96) || (code >= 123 && code <= 126);

/**
 * Free text as a literal in a Postgres regular expression (an ARE): every ASCII punctuation character gets a backslash,
 * and in an ARE a backslash before a character that is not a letter or digit is that character. So `.`, `*`, `(`, `\`,
 * `%`, `_` and the rest all match themselves; letters, digits, spaces and other scripts need nothing.
 */
export function escapeRegexLiteral(raw: string): string {
    return Array.from(raw).map((ch) => (ch.length === 1 && isAsciiPunctuation(ch.charCodeAt(0)) ? `\\${ch}` : ch)).join('');
}

/**
 * A case-insensitive "contains" term's value for a logic tree, from free text, every character the reader typed kept:
 * use as `` `memo.imatch.${containsForOr(q)}` ``. The regex operator (`~*`) and not ILIKE because PostgREST turns
 * every `*` in a LIKE pattern into `%`, so a LIKE search cannot carry an asterisk as itself (escapeLikePattern sends it
 * as a literal `%`); over an escaped literal (escapeRegexLiteral) `%`, `_` and `*` are plain characters, and an
 * unanchored ARE is a substring match. Then quoted (quoteFilterValue), so nothing typed can close the term.
 */
export function containsForOr(raw: string): string {
    return quoteFilterValue(escapeRegexLiteral(raw));
}

/** The most characters of a list's search box that are searched. */
export const LIST_SEARCH_MAX = 100;

/** What a list's search box asks for: every row, no row (answer none and count 0 with no read), or the `.or()` tree to add. */
export type ListSearch = { rows: 'all' } | { rows: 'none' } | { rows: 'matching'; or: string };

/**
 * A searched list's filter, one for the list and its count. An empty box is every row; text with no letter or figure in any
 * alphabet matches no row; anything else is a "contains" over `columns` with every character typed kept (containsForOr), so an
 * address, an underscore and every alphabet search as typed.
 */
export function listSearchOf(raw: unknown, columns: readonly string[]): ListSearch {
    // A control character or half a pair is no text a column can hold.
    const typed = String(raw ?? '').replace(/[\p{Cc}\p{Cs}]/gu, ' ').trim();
    if (typed === '') return { rows: 'all' };
    if (!/[\p{L}\p{N}]/u.test(typed)) return { rows: 'none' };
    const value = containsForOr(Array.from(typed).slice(0, LIST_SEARCH_MAX).join('').trim());
    return { rows: 'matching', or: columns.map((c) => `${c}.imatch.${value}`).join(',') };
}

/** Encoded characters one read's filter terms may come to: they ride in its address, which PostgREST repeats in a header no longer than 16 kB. */
export const FILTER_CHARS = 6_000;
/**
 * Things to ask about in filter terms, as many to a read as its address holds. `termsOf` gives a thing's own terms; one longer than the
 * whole budget still goes, alone.
 */
export function chunkedByFilter<T>(things: readonly T[], termsOf: (t: T) => readonly string[], most: number): T[][] {
    const out: T[][] = [];
    let used = 0;
    for (const t of things) {
        const size = termsOf(t).reduce((n, term) => n + encodeURIComponent(term).length + 3, 0);
        if (out.length === 0 || used + size > FILTER_CHARS || out[out.length - 1].length >= most) { out.push([]); used = 0; }
        out[out.length - 1].push(t);
        used += size;
    }
    return out;
}

/** One character as a database's own case folding may pair it: its lower case, and the lower case of its upper case. */
const caseless = (c: string): string => {
    const low = Array.from(c.toLowerCase())[0];
    const up = Array.from(low.toUpperCase());
    return up.length === 1 ? Array.from(up[0].toLowerCase())[0] : low;
};
/**
 * Text compared as a case-blind match of the database's might: at least as loosely, so a row it matched is always placed. Postgres and
 * toLowerCase() differ on the dotted and the dotless i, the long s, the Kelvin sign and the final sigma.
 */
export const caselessText = (s: string): string => Array.from(s).map(caseless).join('');
