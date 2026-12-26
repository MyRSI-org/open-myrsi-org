// The requests in the viewer's own scope (the board, or their own and those they respond to; lib/db.ts viewerRowScope),
// every word in SQL beside the scope, newest first, through REQUEST_SEARCH_SELECT (the window's fields a hit shows, as the
// window's projection sends them; no history, no people, no operation link). Matches the id, the service, the place, the
// description and a walk-in's handle; never the feedback or the history. A responder whose own scope was cut reads RECENT
// RECORDS ONLY. Opens the request.

import { readRequestRowsById, REQUEST_SEARCH_COLUMNS, searchRequestRows } from '../../../db.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { RequestSearchRow } from '../../mappers.js';

/** A request as a row names it (the search hit and the recents' row alike), from the lean search row. */
const requestRecordOf = (r: RequestSearchRow): SearchRecord => {
    const handle = r.client?.rsiHandle || r.unregisteredClientRsiHandle || '';
    return {
        kind: 'request',
        id: r.id,
        title: r.serviceType || r.id,
        sub: [r.location, handle].filter((s): s is string => typeof s === 'string' && s !== '').join(' · '),
        link: `?view=request-detail&request=${r.id}`,
        status: r.status,
        mono: r.id,
    };
};

export const requestAdapter: SearchAdapter = {
    kind: 'request',
    mirrors: { subset: 'requests' },
    dated: true,
    involves: true,
    // `since:`/`before:` on created_at and `@` on the client, both in SQL before the cut (searchRequestRows).
    readsWindow: true,
    // The scope's responder read, then the rows (the Client role's read is cached).
    statements: 2,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return REQUEST_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        const { requests, scopeSaturated } = await searchRequestRows(organizationId, viewer, words, cap + 1, { since, before, involves });
        const rows: SearchHit[] = [];
        for (const r of requests) {
            const own = r.clientId === viewer.id || (r.assignedMemberIds ?? []).includes(viewer.id);
            const hit = hitOf(words, {
                exact: [r.id],
                names: [r.id, r.serviceType ?? ''],
                body: [r.location ?? '', r.description ?? '', r.unregisteredClientRsiHandle ?? ''],
            }, { ...requestRecordOf(r), at: r.createdAt ?? null, mine: isRecentlyMine(own, r.updatedAt, nowMs), snippet: snippetOf(r.description) });
            if (hit) rows.push(hit);
        }
        return { rows, more: requests.length > cap, state: scopeSaturated ? 'recent' : 'server' };
    },
    // The viewer's own scope by id, REQUEST_SEARCH_SELECT.
    recheck: {
        statements: 2,
        async read({ organizationId, viewer, ids }) {
            return (await readRequestRowsById(organizationId, viewer, ids)).map(requestRecordOf);
        },
    },
};
