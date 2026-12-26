// The week's `event`: the events inside the week this viewer may read, gated as the events list is (subset `events`:
// operations:view, the Operations switch, never a Client), each through THE read rule in SQL before the cut (lib/db/events.ts
// readWeekEvents). Mine: posted by the viewer, or their answer Going or Maybe. My unit: a unit's event whose unit is in the
// tree, or one a live member of the tree said Going to (named, as the page names those going to every reader). The org: every
// event the rule gives, a taken patch day included. One row: the title, the place, the viewer's own answer, Cancelled. Never
// an ally's event, anyone else's Can't (the viewer's own in Mine only) or a head count.

import { readWeekEvents, type WeekEventRow } from '../../events.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

/** The viewer's own answer, in the page's words (components/views/events/eventsModel.ts ANSWER_WORDS). */
const ANSWER_WORDS = Object.freeze({ going: 'Going', maybe: 'Maybe', cant: "Can't" });

/** A week row of one event, field by field. */
export function eventWeekRow(e: WeekEventRow, scope: WeekScope, viewerId: number): WeekRow {
    const answer = e.myAnswer === null || (e.myAnswer === 'cant' && scope !== 'mine') ? null : ANSWER_WORDS[e.myAnswer];
    const row: WeekRow = {
        kind: 'event',
        id: e.id,
        title: e.title,
        sub: [e.placeLabel, answer].filter((s): s is string => typeof s === 'string' && s.trim() !== '').join(' · '),
        at: e.startsAt,
        endsAt: null,
        link: `?view=event-detail&event=${e.id}`,
        mine: e.postedBy === viewerId || e.myAnswer === 'going' || e.myAnswer === 'maybe',
    };
    if (e.cancelledAt !== null) row.status = 'Cancelled';
    if (scope === 'unit' && e.going.length > 0) row.people = [...e.going];
    return row;
}

export const eventWeekAdapter: WeekAdapter = {
    kind: 'event',
    parts: [{ key: 'events', mirrors: { subset: 'events' }, scopes: ['mine', 'unit', 'org'] }],
    scopes: ['mine', 'unit', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, unit, cap, clientRoleId }) {
        const { rows, more, partial } = await readWeekEvents(organizationId, viewer, {
            scope, from: window.from, to: window.to, cap, unitIds: unit === null ? null : unit.unitIds, clientRoleId,
        });
        return { rows: rows.map((e) => eventWeekRow(e, scope, viewer.id)), more, partial };
    },
};
