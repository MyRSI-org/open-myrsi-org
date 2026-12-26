// 034's wiki_search through searchWikiPages, unchanged; the reader's level as it reads and the caveats they hold, in the same
// SQL as the match, the rank and the cut (a page they may not read takes no place). Each term is handed quoted, so the text
// search reads no `or` and no `-word`. Matches the page's sections, title and summary, never a link's words. Opens the page at
// its best section.

import { readWikiPagesById, searchWikiPages } from '../../wikiSearch.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit } from '../../../search/kinds.js';

/** The match marks wiki_search puts around a hit, dropped for the ladder. */
const unmark = (s: string): string => s.replace(/[\uE000\uE001]/g, '');

export const wikiAdapter: SearchAdapter = {
    kind: 'wiki',
    mirrors: { subset: 'wiki_search' },
    // A row carries no date (wiki_search returns none), so a date window leaves the Wiki unasked and the line says so.
    dated: false,
    involves: false,
    statements: 1,
    matches: ['wiki_page_sections.words', 'wiki_pages.title', 'wiki_pages.summary'],
    async read({ organizationId, viewer, words, since, before, involves, cap }) {
        if (since !== null || before !== null || involves !== null) throw new Error('wiki: a page is narrowed by no date and no member');
        const q = words.map((w) => `"${w.replace(/"/g, ' ')}"`).join(' ');
        const found = await searchWikiPages(organizationId, viewer, q, { limit: cap });
        const rows: SearchHit[] = [];
        for (const p of found.pages) {
            const marks = [...(p.level > 0 ? [`L${p.level}`] : []), ...p.caveatCodes];
            // The text search stems ("runs" finds "running"): a page it matched stands on rung 4 when no word is in what
            // the row shows letter for letter.
            const hit = hitOf(words, { exact: [], names: [p.title], body: [p.heading ?? '', unmark(p.snippet)] }, {
                id: p.id,
                kind: 'wiki',
                title: p.title,
                sub: p.heading ?? '',
                at: null,
                link: p.headingId ? `?view=wiki&page=${p.id}&section=${p.headingId}` : `?view=wiki&page=${p.id}`,
                mine: false,
                snippet: p.snippet || undefined,
                marks: marks.length > 0 ? marks : undefined,
            }, 4);
            if (hit) rows.push(hit);
        }
        return { rows, more: found.truncated, state: 'server' };
    },
    // The page's own read rule by id.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            return (await readWikiPagesById(organizationId, viewer, ids))
                .map((p) => ({ kind: 'wiki' as const, id: p.id, title: p.title, sub: '', link: `?view=wiki&page=${p.id}`, classified: p.classified }));
        },
    },
};
