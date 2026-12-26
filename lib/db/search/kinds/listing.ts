// The Marketplace shelf at scope OWN (the org's and its members' live listings), gated as the shelf is
// (marketplace:shelf; marketplace:view, the Marketplace switch, never a Client), read through 036's own function with no
// allied and no platform reach; an allied or platform listing is never found. 036's `q` takes the longest word; every
// word is held on the title and the description the row's record shows. Opens the listing.

import { LISTING_SEARCH_COLUMNS, readOwnListingsById, searchOwnShelf } from '../../marketplace/reads/shelf.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';

const TYPE_WORDS: Readonly<Record<string, string>> = Object.freeze({ sell: 'Selling', buy: 'Buying', offer: 'Offering', request: 'Wanted' });
const KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({ item: 'Goods', service: 'Service' });

/** A listing as the search draws it and the recents re-check names it. */
const listingRecordOf = (l: { id: string; title: string; kind: string; listing_type: string }): SearchRecord => ({
    kind: 'listing',
    id: l.id,
    title: l.title,
    sub: [TYPE_WORDS[l.listing_type] ?? null, KIND_WORDS[l.kind] ?? null].filter((s): s is string => !!s).join(' · '),
    link: `?view=marketplace&listing=${l.id}`,
});

/** 036's page holds at most 50: a group shows one fewer than it reads, so a further row is proved, never assumed. */
const SHELF_READ = 50;

export const listingAdapter: SearchAdapter = {
    kind: 'listing',
    mirrors: { action: 'marketplace:shelf' },
    dated: true,
    involves: false,
    // The page, then the descriptions of its rows.
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return LISTING_SEARCH_COLUMNS; },
    async read({ organizationId, words, since, before, involves, cap }) {
        if (since !== null || before !== null || involves !== null) throw new Error('listing: `since:`, `before:` and `@` arrive with T3');
        const longest = [...words].sort((a, b) => b.length - a.length)[0] ?? '';
        const show = Math.min(cap, SHELF_READ - 1);
        const found = await searchOwnShelf(organizationId, longest, show + 1);
        const rows: SearchHit[] = [];
        for (const l of found) {
            const hit = hitOf(words, { exact: [], names: [l.title], body: [l.description ?? ''] }, {
                ...listingRecordOf(l), at: l.created_at, mine: false, snippet: snippetOf(l.description),
            });
            if (hit) rows.push(hit);
        }
        const cut = found.length > show;
        // 045's `q` also matches a tag and a linked stock's commodity name, which the row here does not hold, so the belt can
        // drop a row the page counted. A cut proves a further row only when one word was sent and every row read was kept.
        // Otherwise the rows past the cut were never held on the words: the group looked at recent records only.
        if (cut && (words.length > 1 || rows.length <= show)) return { rows: rows.slice(0, show), more: false, state: 'recent' };
        return { rows: rows.slice(0, show), more: cut, state: 'server' };
    },
    // A live listing of ours, by id.
    recheck: {
        statements: 1,
        async read({ organizationId, ids }) {
            return (await readOwnListingsById(organizationId, ids)).map(listingRecordOf);
        },
    },
};
