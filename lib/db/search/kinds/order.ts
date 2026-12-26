// The orders list's own read (gov_orders; gov:view, the Government switch, the Client role id) with every word in the
// number or the title in SQL, newest first, before the cut. In force by default; ended orders (revoked, expired, and the
// viewer's own drafts, as All orders lists them) only on "Show ended orders too". Another member's draft never, in SQL.
// Opens the order on the page that lists it.

import { readOrderRowsById, searchOrderRows, ORDER_SEARCH_COLUMNS } from '../../government/reads/orders.js';
import { governmentLink } from '../../../governmentLinks.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { GovOrderRow } from '../../../governmentReads.js';

/** The status words the orders pages use. */
const ORDER_STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
    active: 'In force', expired: 'Expired', revoked: 'Revoked', draft: 'Draft',
});

/** The page an order sits on: In force, My drafts, or All orders for one that has ended. */
const orderPageOf = (status: string): 'orders' | 'my-drafts' | 'all-orders' =>
    status === 'active' ? 'orders' : status === 'draft' ? 'my-drafts' : 'all-orders';

const orderRecordOf = (r: GovOrderRow): SearchRecord => ({
    kind: 'order',
    id: r.id,
    title: r.title,
    sub: [r.issuerOffice?.name ?? '', r.appliesToAll ? 'Applies to everyone' : ''].filter((s) => s !== '').join(' · '),
    link: governmentLink('order', r.id, orderPageOf(r.status)),
    status: ORDER_STATUS_WORDS[r.status] ?? undefined,
    mono: r.number ?? undefined,
});

export const orderAdapter: SearchAdapter = {
    kind: 'order',
    mirrors: { subset: 'gov_orders' },
    dated: true,
    // `@` is the issuer (every row names them), in SQL before the cut.
    involves: true,
    // The orders, then their issuers, offices and units, one after another.
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return ORDER_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap, ended, nowMs }) {
        if (since !== null || before !== null) throw new Error('order: `since:` and `before:` are narrowed on the row\'s date in run.ts');
        const rows = await searchOrderRows(organizationId, viewer, { words, ended, take: cap + 1, issuerId: involves }, nowMs);
        const hits: SearchHit[] = [];
        for (const r of rows) {
            const own = r.issuer?.id === viewer.id;
            const hit = hitOf(words, { exact: [r.number ?? ''], names: [r.number ?? '', r.title], body: [] }, {
                ...orderRecordOf(r),
                at: r.createdAt ?? null,
                mine: isRecentlyMine(own, r.createdAt, nowMs),
                snippet: snippetOf(r.preamble),
            });
            if (hit) hits.push(hit);
        }
        return { rows: hits, more: rows.length > cap, state: 'server' };
    },
    // The list's own rule by id: any order of this org but another member's draft.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids, nowMs }) {
            return (await readOrderRowsById(organizationId, viewer, ids, nowMs)).map(orderRecordOf);
        },
    },
};
