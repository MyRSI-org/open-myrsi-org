import { useMemo } from 'react';
import type { ConsoleBlock, ConsolePageMeta } from '../types';
import { consolePage, isConsolePageId, type ConsolePageId } from '../lib/adminConsole/pages';
import { subsetQuery, useConsoleRead, type ConsoleRead } from '../components/views/admin/console/shell/useConsoleRead';

/**
 * A console page's footnote: the permission that let the viewer in, its words, and how many OTHER people
 * hold it. Home and the index pages have no footnote, so they read nothing (null query).
 *
 * The body lands only in its own shape: a body that is not one is an error, never a guessed footnote.
 * Slices 3–5 read their page's footnote through ConsolePage, which calls this.
 */
const isBlock = (b: unknown): b is ConsoleBlock<number | 'many'> => {
    if (!b || typeof b !== 'object') return false;
    const s = (b as { state?: unknown }).state;
    if (s === 'unavailable') return true;
    if (s !== 'ok') return false;
    const d = (b as { data?: unknown }).data;
    return d === 'many' || (typeof d === 'number' && Number.isSafeInteger(d) && d >= 0);
};

export function landPageMeta(raw: unknown): ConsolePageMeta | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isConsolePageId(r.page) || typeof r.permission !== 'string' || r.permission === '') return null;
    if (r.label !== null && typeof r.label !== 'string') return null;
    if (!isBlock(r.others)) return null;
    return { page: r.page, permission: r.permission, label: r.label as string | null, others: r.others };
}

/** True for a page that draws a footnote: one with its own permissions (never Home or an index). */
export const pageHasFootnote = (page: ConsolePageId): boolean => consolePage(page).anyOf.length > 0;

export function useConsolePageMeta(page: ConsolePageId, refreshKey?: unknown): ConsoleRead<ConsolePageMeta> {
    const query = useMemo(() => (pageHasFootnote(page) ? subsetQuery('console_page_meta', { page }) : null), [page]);
    return useConsoleRead(query, landPageMeta, refreshKey);
}
