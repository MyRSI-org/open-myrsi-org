// The bills page and the statute book (gov_bills and gov_statutes, gated alike; gov:view, the Government switch, the
// Client role id; the kind mirrors the statute book) as one read of their table, every word in the title or the
// summary in SQL as both lists match, newest first, before the cut. A Draft only its author's, in SQL. No count is
// read. Opens the bill on Bills, an act on the Statute book.

import { readLawRowsById, searchLawRows, LAW_SEARCH_COLUMNS, type LawSearchRow } from '../../government/reads/lists.js';
import { billLink } from '../../../governmentLinks.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';

/** An act: a bill that passed, and what became of it (the statute book's statuses). */
const ACT_STATUSES: ReadonlySet<string> = new Set(['Passed', 'Repealed', 'Amended']);

const lawRecordOf = (r: LawSearchRow): SearchRecord => {
    const act = ACT_STATUSES.has(r.status);
    return {
        kind: 'law',
        id: String(r.id),
        title: r.title,
        sub: act ? 'Act' : 'Bill',
        link: billLink(r.id, act ? 'statute' : 'bills'),
        status: r.status,
    };
};

export const lawAdapter: SearchAdapter = {
    kind: 'law',
    mirrors: { subset: 'gov_statutes' },
    dated: true,
    involves: false,
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return LAW_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        if (since !== null || before !== null || involves !== null) throw new Error('law: `since:`, `before:` and `@` arrive with T3');
        const rows = await searchLawRows(organizationId, viewer, { words, take: cap + 1 });
        const hits: SearchHit[] = [];
        for (const r of rows) {
            const hit = hitOf(words, { exact: [], names: [r.title], body: [r.summary ?? ''] }, {
                ...lawRecordOf(r),
                at: r.created_at ?? null,
                mine: isRecentlyMine(r.author_id === viewer.id, r.updated_at, nowMs),
                snippet: snippetOf(r.summary),
            });
            if (hit) hits.push(hit);
        }
        return { rows: hits, more: rows.length > cap, state: 'server' };
    },
    // The lists' own rule by id: a bill or an act of this org, another member's draft never.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            return (await readLawRowsById(organizationId, viewer, ids.map(Number))).map(lawRecordOf);
        },
    },
};
