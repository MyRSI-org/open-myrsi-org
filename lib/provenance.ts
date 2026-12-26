/**
 * The sentence that says what was actually searched, counted or exported, built once here so the
 * on-screen line (`components/shared/ui/surface/Provenance.tsx`) and the last row of a CSV export
 * (`lib/db/*.ts`) say the same thing.
 *
 * THE RULE: a bounded read discloses its bound at the point of reading — not in a tooltip, not
 * on hover, not in the docs. And a zero result from a bounded read is never "nothing found"; it
 * is "nothing found in what we looked at".
 *
 * Three states, and the fourth is silence:
 *   SERVER · COMPLETE — nothing to disclose; every function here returns null.
 *   CACHE            — the read only looked at what the browser already held.
 *   PARTIAL · CAPPED — the read stopped at a ceiling; the rest exists and was not shown.
 * A server read that came back short (`of > counted`) is a partial read and is treated as one.
 * A partial read whose numbers show the cap was NOT reached is a complete read and is silent
 * (see `isBoundedRead`) — `scope` alone does not assert truncation.
 *
 * Plain module, no React and no imports, so it compiles under both tsconfigs and the server's
 * CSV writers can import it without dragging the component tree in. This is the generalisation
 * of the `** TRUNCATED — … **` rows in `lib/db/finances.ts` and `lib/db/quartermaster.ts`; the
 * word TRUNCATED stays in the partial row because the files' readers and two tests key on it.
 */

export type ProvenanceScope = 'server' | 'cache' | 'partial';

export interface ProvenanceInput {
    scope: ProvenanceScope;
    /**
     * What was looked at or shown: the records SEARCHED for a cache read ("200 of your requests
     * were searched"), the rows SHOWN for a partial one ("Showing 5,000 of 8,412"). Not the hit
     * count — a search with no hits still looked at `counted` records, which is exactly what the
     * empty state has to say.
     */
    counted: number;
    /** The true total when the reader knows it; null when it does not (a cache usually cannot). */
    of: number | null;
    /** The ceiling a partial read stopped at, for the sentence when `of` is unknown. */
    limit?: number;
    /** Plural noun: "requests", "entries", "members". */
    what: string;
    /**
     * The singular of `what` ("request", "entry"), used when a count is exactly one: "1 record
     * was searched". The kit never guesses it from the plural; without it a count of one takes
     * the partitive ("1 of the records was searched"), so no line ever reads "1 records".
     */
    whatOne?: string;
    /** ISO timestamp of the OLDEST record that WAS looked at (cache / partial). Nothing older was. */
    oldest?: string;
    /** Whose records the count is of. Absent → "200 requests were searched". */
    whose?: 'your' | "the org's";
    /**
     * Partial reads only: the sentence naming the control the reader ACTUALLY has to see the
     * rest. Default "Narrow the range to see the rest." — right for a date-ranged list, a lie for
     * an export that takes no range (the inventory CSV has nothing to narrow; its remedy is to
     * archive). A remedy that does not exist is a claim the app cannot make, so a caller without
     * a range passes its own. An empty string prints no remedy sentence at all — the headline
     * still discloses the bound. Ignored for cache reads, whose remedy is the server.
     */
    remedy?: string;
}

export interface ProvenanceDisclosure {
    /** No trailing full stop — the CSV row and the screen add their own punctuation. */
    headline: string;
    /** Empty string when there is no second sentence (a cache read with no `oldest`). */
    detail: string;
}

export interface ProvenanceFormat {
    /**
     * How a date in the sentence is printed. Default is the ISO calendar date. The on-screen line
     * passes the viewer's date preference in; the CSV row passes the full UTC instant when `oldest`
     * carries a time (see `provenanceCsvRow`). The words around the date are the same either way.
     */
    formatDate?: (iso: string) => string;
}

/** The on-screen chip and the headline share it. */
export const CACHE_QUALIFIER = 'Recent records only';

/** The sentence for a zero result from a bounded read. Never shortened to "Nothing found". */
export const EMPTY_BOUNDED_SENTENCE = 'Nothing found in what we looked at';

/** The partial remedy when the caller names none: the date-ranged list is the common case. */
const DEFAULT_REMEDY = 'Narrow the range to see the rest.';

/** Locale pinned so the server and the browser print the same string. */
const grouped = (n: number): string => n.toLocaleString('en-GB');

/**
 * A count and its noun, agreeing in number: "200 requests", "1 request". Only the caller knows
 * what one of its things is called, so the singular is used only when it is passed; without it a
 * count of one takes the partitive, "1 of the requests", which keeps the plural right.
 */
const countOf = (n: number, what: string, whatOne: string | undefined): string =>
    n !== 1 ? `${grouped(n)} ${what}` : whatOne ? `1 ${whatOne}` : `1 of the ${what}`;

/** "entries" → "Entries", for the noun that opens the partial older-than sentence. */
const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A calendar date with no time component: `2026-06-12`. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** ISO calendar date in UTC, or null when the input is not a date we can stand behind. */
const isoDate = (iso: string): string | null => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/**
 * For the file: the instant to the second in UTC (`2026-06-12T14:23:11Z`) when `oldest` carries
 * a time component, the calendar date when it does not. An auditor re-exporting from a date-only
 * boundary would skip the same-day entries below the ceiling — the ledger passes a full instant
 * and the file has to carry it. Only called with input `isoDate` already accepted.
 */
const isoInstantOrDate = (iso: string): string => {
    if (DATE_ONLY.test(iso.trim())) return isoDate(iso) ?? '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
};

/**
 * True when the read did NOT cover everything. Server-complete is the one state with nothing
 * to disclose. `scope` alone does not assert truncation — the numbers can overrule it:
 *
 *   server  → bounded only when a known total exceeds the count (the read came back short).
 *   partial → a cap that was not reached is a complete read. NOT bounded when the known total
 *             is at or below the count (`{counted: 120, of: 120}`), or when the total is
 *             unknown but the count sits below the ceiling (`{counted: 120, of: null, limit:
 *             5000}`). With neither a total nor a ceiling the scope is taken at its word.
 *             `{counted: 5,000, of: null, limit: 5,000}` — the ledger AT its ceiling — is bounded.
 *   cache   → always bounded: a cache cannot vouch for what it never held, so no count of its
 *             own proves coverage.
 */
export function isBoundedRead(input: ProvenanceInput): boolean {
    const { scope, counted, of: total, limit } = input;
    if (scope === 'cache') return true;
    if (scope === 'server') return total !== null && total > counted;
    if (total !== null) return total > counted;
    if (limit !== undefined) return counted >= limit;
    return true;
}

/**
 * The disclosure for a read, or null when there is nothing to disclose (server-complete: scope
 * `server` and `of` is null or equals `counted`; a server `of` below `counted` is a caller
 * inconsistency, not a bound, and stays silent rather than inventing one; a partial read whose
 * numbers show the cap was not reached — see `isBoundedRead`).
 *
 *   cache   → "Recent records only — 200 of your requests were searched"
 *              ("1 record was searched" with `whatOne`; never "1 records")
 *              + "Anything older than 2026-06-12 was not looked at." (only with `oldest`)
 *   partial → "Showing 5,000 of 8,412 entries" / "Showing the first 5,000 entries (ceiling 5,000)"
 *              + "Entries older than 2026-06-12 are not included." (only with `oldest` — the
 *              ledger export names its oldest included entry, and this keeps that claim)
 *              + the `remedy` ("Narrow the range to see the rest." by default)
 *
 * The two older-than sentences differ on purpose. A cache never held the older records — it
 * did not LOOK. A server cap DID look and excluded them; "was not looked at" would understate
 * what the server knows, so the partial sentence says "are not included".
 */
export function provenanceDisclosure(input: ProvenanceInput, format: ProvenanceFormat = {}): ProvenanceDisclosure | null {
    if (!isBoundedRead(input)) return null;
    const { counted, of: total, limit, what, whatOne, oldest, whose } = input;
    // A date we cannot parse is a date we cannot claim: the older-than sentence is dropped, not
    // printed as "Invalid Date" or "unknown".
    const fmt = format.formatDate ?? ((iso: string) => isoDate(iso) ?? '');
    const oldestText = oldest !== undefined && isoDate(oldest) !== null ? fmt(oldest) : '';

    if (input.scope === 'cache') {
        // "200 of your requests" when we know whose (a count of one needs no singular there);
        // "200 requests" / "1 request" when we do not. The verb agrees with the count.
        const subject = whose ? `${grouped(counted)} of ${whose} ${what}` : countOf(counted, what, whatOne);
        return {
            headline: `${CACHE_QUALIFIER} · ${subject} ${counted === 1 ? 'was' : 'were'} searched`,
            detail: oldestText ? `Anything older than ${oldestText} was not looked at.` : '',
        };
    }

    // partial, or a server read that came back short of a known total. After "of N" the noun
    // agrees with N; a total of one with no singular given puts the plural beside the count
    // instead (that count is 0, since a bounded read shows fewer than its total).
    const headline = total === null
        ? `Showing the first ${countOf(counted, what, whatOne)}${limit !== undefined ? ` (ceiling ${grouped(limit)})` : ''}`
        : total !== 1
            ? `Showing ${grouped(counted)} of ${grouped(total)} ${what}`
            : whatOne
                ? `Showing ${grouped(counted)} of 1 ${whatOne}`
                : `Showing ${grouped(counted)} ${what} of 1`;
    const olderThan = oldestText ? `${capitalise(what)} older than ${oldestText} are not included.` : '';
    const remedy = input.remedy ?? DEFAULT_REMEDY;
    const detail = [olderThan, remedy].filter(Boolean).join(' ');
    return { headline, detail };
}

/**
 * The sentence a CSV export appends as its LAST row, full-width in column A, or null when the
 * export is complete. A partial file keeps the word TRUNCATED at the front — the file's readers
 * (and `tests/inventoryExportPaging.test.ts`, `tests/listQueryCaps.test.ts`) key on it. Dates
 * are ISO here, always: a file has no viewer preference to honour. And where `oldest` carries a
 * time, the row prints the full UTC instant, not the calendar date — a file is an audit
 * boundary, and a date alone would let a re-export skip the same-day entries below the ceiling.
 * The screen line keeps the viewer's date format; the screen is not an audit file.
 *
 *   ** TRUNCATED — Showing the first 5,000 entries (ceiling 5,000). Entries older than
 *      2026-06-12T14:23:11Z are not included. Re-export with a narrower fromDate/toDate range
 *      to see the rest. **
 */
export function provenanceCsvRow(input: ProvenanceInput): string | null {
    const d = provenanceDisclosure(input, { formatDate: isoInstantOrDate });
    if (!d) return null;
    const prefix = input.scope === 'cache' ? '' : 'TRUNCATED · ';
    const body = d.detail ? `${d.headline}. ${d.detail}` : `${d.headline}.`;
    return `** ${prefix}${body} **`;
}

/**
 * The honest empty for a bounded read: "Nothing found in what we looked at". Null for a
 * complete server read, whose empty state may say plainly that there is nothing.
 *
 * Keyed on the BOUND, not on `counted`: the caller renders an empty state when its hit list is
 * empty, and `counted` is what was looked at (200 cached requests, none matching), which is the
 * very number that makes the sentence honest. A `counted` of zero on a bounded read is the same
 * sentence — nothing was found in the nothing we held.
 */
export function emptyDisclosure(input: ProvenanceInput): string | null {
    return isBoundedRead(input) ? EMPTY_BOUNDED_SENTENCE : null;
}
