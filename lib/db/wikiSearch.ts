// =============================================================================
// Search by section
// =============================================================================
// `searchWikiPages` runs 034's public.wiki_search with the reader's level AS IT READS (the lapse applied once to the acting
// member) and the caveats they hold: the gate is in the same SQL as the match, the rank and the cut, so a page the reader
// may not read takes no place, moves no rank and never makes the answer `truncated` (the function answers at most `limit +
// 1` readable pages). A hit names its page, its best section (the heading id, null for the words before the first heading
// or a match on the title or summary alone) and the page's classification words (its level and caveat codes), with one
// fragment of the section's words. No count of what the reader may not read. The query is trimmed and cut to
// WIKI_SEARCH_Q_MAX characters before anything is asked; an empty one asks nothing. A failure throws (the client's
// Unavailable), never an empty result. A link's words are never searched: a page's sections hold its own words only
// (lib/wiki/bodyText.ts), so a red link's label or a live link's title finds nothing.
import { gateWikiPages, wikiPageIdOf, wikiViewerLevel, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { rowsOf, callRpc, IntelReadError, selectFrom } from './intel/reads/common.js';
import { isWikiTemplate } from '../wiki/vocab.js';
import type { WikiSearchHit, WikiSearchResult } from '../../types.js';

/** The query, at most (034's left(p_q, 200)). */
export const WIKI_SEARCH_Q_MAX = 200;
/** Hits a search, by default and at most (034 clamps the same). */
export const WIKI_SEARCH_DEFAULT = 25;
export const WIKI_SEARCH_MAX = 50;

const HEADING_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** The words searched: trimmed, cut to WIKI_SEARCH_Q_MAX characters (code points, as Postgres counts them), trimmed again. */
export function wikiSearchQuery(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return Array.from(raw.trim()).slice(0, WIKI_SEARCH_Q_MAX).join('').trim();
}

const clampLimit = (raw: unknown): number => Math.min(Math.max(Math.trunc(Number(raw)) || WIKI_SEARCH_DEFAULT, 1), WIKI_SEARCH_MAX);
const heldOf = (viewer: WikiViewerCtx): number[] => [...new Set((viewer.limitingMarkers ?? []).map((m) => m.id).filter((n) => Number.isSafeInteger(n)))];

interface SearchRow {
    page_id: string; title: string; template: string | null; classification_level: number | null; caveat_codes: string[] | null;
    heading_id: string | null; heading: string | null; snippet: string | null;
}

function toHit(r: SearchRow): WikiSearchHit {
    const id = wikiPageIdOf(r.page_id);
    if (!id || typeof r.title !== 'string') throw new IntelReadError('the search (a hit without its page)');
    const headingId = typeof r.heading_id === 'string' && HEADING_ID_RE.test(r.heading_id) ? r.heading_id : null;
    return {
        id, title: r.title, template: isWikiTemplate(r.template) ? r.template : 'plain',
        level: Math.max(0, Math.floor(Number(r.classification_level) || 0)),
        caveatCodes: Array.isArray(r.caveat_codes) ? r.caveat_codes.filter((c): c is string => typeof c === 'string') : [],
        headingId, heading: headingId && typeof r.heading === 'string' ? r.heading : null,
        snippet: typeof r.snippet === 'string' ? r.snippet : '',
    };
}

/**
 * These pages as the reader may read them (the Wiki's read rule in SQL, the same gate as the page's own read), each with its
 * title and whether it is classified, for the recents' re-check. Another org's page, one the reader may not read and none at
 * all are simply absent. Strict: a failed read throws.
 */
export async function readWikiPagesById(organizationId: string, viewer: WikiViewerCtx | null | undefined, ids: readonly unknown[]): Promise<Array<{ id: string; title: string; classified: boolean }>> {
    if (!organizationId) throw new Error('readWikiPagesById: organizationId is required');
    if (!viewer) throw new Error('readWikiPagesById: the reader is required');
    const wanted = [...new Set(ids.map(wikiPageIdOf).filter((id): id is string => id !== null))];
    if (wanted.length === 0) return [];
    const q = gateWikiPages(selectFrom('wiki_pages', `id, title, classification_level, page_marks:wiki_page_limiting_markers(marker_id), ${WIKI_UNHELD_EMBED}`)
        .eq('organization_id', organizationId).in('id', wanted), viewer);
    type Row = { id: string; title: string; classification_level?: unknown; page_marks?: Array<{ marker_id?: unknown } | null> | null };
    const rows = rowsOf<Row>(await q.order('id', { ascending: true }).limit(wanted.length), 'the pages');
    // A level above 0 or any caveat (the reader's isClassifiedPage, from the row).
    const classifiedRow = (r: Row): boolean => (Number(r.classification_level) || 0) > 0 || (r.page_marks ?? []).some((m) => m !== null);
    return rows.filter((r) => wikiPageIdOf(r.id) !== null && typeof r.title === 'string')
        .map((r) => ({ id: wikiPageIdOf(r.id) as string, title: r.title, classified: classifiedRow(r) }));
}

/**
 * Search the pages this reader may read, by section: the best section of each matching page, ranked (then the most recently
 * updated), at most `limit` (default WIKI_SEARCH_DEFAULT, clamped 1 to WIKI_SEARCH_MAX), `truncated` when more readable
 * pages match. Strict: a failed read throws.
 */
export async function searchWikiPages(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, rawQ: unknown, opts: { limit?: unknown } = {},
): Promise<WikiSearchResult> {
    if (!organizationId) throw new Error('searchWikiPages: organizationId is required');
    if (!viewer) throw new Error('searchWikiPages: the reader is required');
    const limit = clampLimit(opts.limit);
    const q = wikiSearchQuery(rawQ);
    if (!q) return { pages: [], truncated: false, cap: limit, queryUsed: '' };
    const rows = rowsOf<SearchRow>(await callRpc('wiki_search', {
        p_org: organizationId, p_level: wikiViewerLevel(viewer), p_held: heldOf(viewer), p_q: q, p_limit: limit,
    }), 'the search');
    return { pages: rows.slice(0, limit).map(toHit), truncated: rows.length > limit, cap: limit, queryUsed: q };
}
