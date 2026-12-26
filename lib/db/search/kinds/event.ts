// The events of this org, gated as the events list is (subset `events`; operations:view, the Operations switch, never a
// Client), each row through the events' own read rule in SQL before the cut (lib/db/events.ts searchEventRows; a unit's event
// only to that unit and the units under it, its author or operations:manage; an ally's event is never ours to find). Matches
// the title and the place, as the Events tab shows them; a cancelled event is found as the Cancelled tab lists it. Opens the
// event's page.

import { EVENT_SEARCH_COLUMNS, searchEventRows, type EventSearchRow } from '../../events.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';

/** Who an event is for, in the tab's words (components/views/events/eventsModel.ts AUDIENCE_WORDS; a unit by no name here). */
const AUDIENCE_WORDS: Readonly<Record<string, string>> = Object.freeze({ org: 'Everyone in the org', unit: 'A unit', allies: 'Allies too' });

/** An event as the search draws it and the recents re-check names it. */
const eventRecordOf = (e: EventSearchRow): SearchRecord => ({
    kind: 'event',
    id: e.id,
    title: e.title,
    sub: [e.placeLabel, AUDIENCE_WORDS[e.audience] ?? null].filter((s): s is string => typeof s === 'string' && s.trim() !== '').join(' · '),
    link: `?view=event-detail&event=${e.id}`,
    ...(e.cancelledAt !== null ? { status: 'Cancelled' } : {}),
});

export const eventAdapter: SearchAdapter = {
    kind: 'event',
    mirrors: { subset: 'events' },
    // Dated by its start (the date its row shows); the window is narrowed in run.ts on `at`, not in SQL.
    dated: true,
    // No `@` leg: the tab's row names no member.
    involves: false,
    // One statement at a time: the viewer's unit chain, then the read.
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return EVENT_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        if (since !== null || before !== null || involves !== null) throw new Error('event: no window or member is read in SQL');
        const found = await searchEventRows(organizationId, viewer, { words }, cap + 1);
        const rows: SearchHit[] = [];
        for (const e of found.slice(0, cap)) {
            const hit = hitOf(words, { exact: [], names: [e.title], body: [e.placeLabel ?? ''] }, {
                ...eventRecordOf(e),
                at: e.startsAt,
                mine: isRecentlyMine(e.postedBy === viewer.id, e.updatedAt, nowMs),
            });
            if (hit) rows.push(hit);
        }
        return { rows, more: found.length > cap, state: 'server' };
    },
    // The same read rule by id.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            return (await searchEventRows(organizationId, viewer, { ids }, ids.length)).map(eventRecordOf);
        },
    },
};
