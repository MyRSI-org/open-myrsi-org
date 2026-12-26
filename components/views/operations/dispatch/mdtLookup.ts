import { INTEL_SEARCH_MAX, type IntelIndexRow } from '../../../../lib/intelReads';

/**
 * The MDT's look-up over the Index's own search (`intel_index&q=`: the reader's listing rule on the server, their clearance
 * and caveats, the Client denial; a subject they may not read is never in an answer). `q` matches anywhere in a handle and
 * the Index orders by threat word, then last contact, so the handle's own row can sit past the first page: the look-up
 * follows the page's cursor until it finds the row or the search is spent, LOOKUP_PAGES pages at most. A search it could
 * not finish is "could not tell", never "nothing on file".
 */
export const LOOKUP_PAGE_SIZE = 100;
export const LOOKUP_PAGES = 5;
/** The files a handle with no row of its own may be: the first few the search found. */
export const NEAR_MAX = 5;

/** Suggestions while typing: from this many letters, after this pause, a page this size, this many drawn. */
export const SUGGEST_MIN = 2;
export const SUGGEST_DEBOUNCE_MS = 250;
export const SUGGEST_PAGE_SIZE = 25;
export const SUGGEST_MAX = 6;

export type Lookup =
    | { state: 'found'; rows: IntelIndexRow[] }
    | { state: 'none'; near: IntelIndexRow[] }
    | { state: 'failed' };

/** The search words for a handle: trimmed and cut to the Index's own limit (a longer one is refused, never cut by it). */
export const searchWords = (handle: string): string => Array.from(handle.trim()).slice(0, INTEL_SEARCH_MAX).join('');

export const indexQuery = (q: string, limit: number, after?: string | null): string =>
    `intel_index&q=${encodeURIComponent(q)}&limit=${limit}${after ? `&after=${encodeURIComponent(after)}` : ''}`;

/** One page as it landed: its rows and its cursor; null when the answer is not an Index page. */
export function landLookupPage(data: unknown): { rows: IntelIndexRow[]; next: string | null } | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as { intelIndex?: unknown; intelIndexNext?: unknown };
    if (!Array.isArray(d.intelIndex)) return null;
    return { rows: d.intelIndex as IntelIndexRow[], next: typeof d.intelIndexNext === 'string' && d.intelIndexNext !== '' ? d.intelIndexNext : null };
}

const keyOf = (s: string): string => s.trim().toLowerCase();

/**
 * Look a handle up. Every exact row (a person and an org may share a handle) is the answer; with none, the near rows the
 * first page found. A read that fails, an answer that is not a page, or a cursor still waiting after the last page allowed
 * is `failed`.
 */
export async function lookUpHandle(handle: string, read: (query: string) => Promise<unknown>): Promise<Lookup> {
    const wanted = keyOf(handle);
    const q = searchWords(handle);
    if (wanted === '' || q === '') return { state: 'none', near: [] };
    const near: IntelIndexRow[] = [];
    let after: string | null = null;
    for (let i = 0; i < LOOKUP_PAGES; i += 1) {
        const got = landLookupPage(await read(indexQuery(q, LOOKUP_PAGE_SIZE, after)));
        if (!got) return { state: 'failed' };
        const exact = got.rows.filter((r) => typeof r.handle === 'string' && keyOf(r.handle) === wanted);
        if (exact.length > 0) return { state: 'found', rows: exact };
        if (i === 0) near.push(...got.rows.slice(0, NEAR_MAX));
        if (got.next === null) return { state: 'none', near };
        after = got.next;
    }
    return { state: 'failed' };
}
