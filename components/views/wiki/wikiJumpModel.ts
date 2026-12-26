// The Wiki's page ranking, shared by Jump to inside the Wiki and the editor's `[[` picker. Pure: no I/O, no React. It ranks
// through the search ladder: the same rungs the Search page and Jump to use, so the three never disagree about what a good
// match is; they differ only in how deep they look. Only titles score: the tree the reader holds carries no slug, and holds
// only pages they may read.
import type { WikiPage } from '../../../types';
import { compareLadder, ladderRung, type LadderRung } from '../../../lib/search/ladder';
import type { SearchRecord } from '../../../lib/search/kinds';

export interface ScoredPage { page: WikiPage; rung: LadderRung }

/** The deepest rung each surface looks at: Jump to names a page by any part of its title, the picker only by a word's start. */
export const JUMP_PAGE_RUNGS = 3;
export const PICKER_PAGE_RUNGS = 2;

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Inside a rung the tree's own text rank decides, as the v15 jump's title score did: the whole title typed first, then a
 * title the words start, then the rest; the tree's order last. Age does not reorder pages here (the tree's order is the
 * reader's own), so the picker and Jump to list the same pages in the same order for the same words.
 */
function titleRank(title: string, query: string): number {
    const t = norm(title);
    const q = norm(query);
    if (t === q) return 0;
    if (t.startsWith(q)) return 1;
    return 2;
}

/**
 * The pages for these words, best first, at most `max`: with no words, the most recently updated first; else every page
 * whose title the words reach on the ladder down to `deepest` (rung 1 never applies: a page has no id or handle a reader
 * types), ordered by rung, then the title rank above, then the tree's order.
 */
export function rankPages(pages: readonly WikiPage[], query: string, max: number, deepest: LadderRung = JUMP_PAGE_RUNGS): ScoredPage[] {
    const take = Math.max(Math.trunc(max) || 0, 0);
    const words = norm(query).split(' ').filter((w) => w !== '');
    if (words.length === 0) {
        return pages
            .slice()
            .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
            .slice(0, take)
            .map((p) => ({ page: p, rung: 2 as LadderRung }));
    }
    const ranked: Array<{ page: WikiPage; rung: LadderRung; seq: number }> = [];
    pages.forEach((page, index) => {
        const rung = ladderRung(words, { exact: [], names: [page.title], body: [] });
        if (rung === null || rung > deepest) return;
        ranked.push({ page, rung, seq: titleRank(page.title, query) * (pages.length + 1) + index });
    });
    ranked.sort((a, b) => compareLadder(
        { rung: a.rung, mine: false, at: null, id: a.page.id, seq: a.seq },
        { rung: b.rung, mine: false, at: null, id: b.page.id, seq: b.seq },
    ));
    return ranked.slice(0, take).map(({ page, rung }) => ({ page, rung }));
}

/** The reader's tree by page id: built once for a list of pages, never once a page. */
export const pagesById = (pages: readonly WikiPage[]): ReadonlyMap<string, WikiPage> => new Map(pages.map((p) => [p.id, p]));

/** A page's ancestors in the reader's tree (`pagesById`), top first, joined by " › " (empty at the top level). */
export function pageAncestry(page: WikiPage, byId: ReadonlyMap<string, WikiPage>): string {
    const chain: string[] = [];
    let current: WikiPage | undefined = page;
    const seen = new Set<string>();
    while (current?.parentPageId && !seen.has(current.id)) {
        seen.add(current.id);
        const parent = byId.get(current.parentPageId);
        if (!parent) break;
        chain.unshift(parent.title);
        current = parent;
    }
    return chain.join(' › ');
}

/** A page as Jump to offers it (a `wiki` record): where it sits in the tree, opened at its own address. */
export const wikiPageRecord = (page: WikiPage, byId: ReadonlyMap<string, WikiPage>): SearchRecord => ({
    kind: 'wiki', id: page.id, title: page.title, sub: pageAncestry(page, byId), link: `?view=wiki&page=${page.id}`,
});
