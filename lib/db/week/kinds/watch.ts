// The week's `watch`: the cover's slots inside the week, gated as the cover is (mayReadCover: user:toggle_duty, else the keeper's request:dispatch; never a Client), in
// Watches mode only: below it the kind is ABSENT (an org that never runs a rota never sees the word), a mode that cannot be read `failed` (lib/db/dutyCover.ts
// readWeekDutyMode, once a call: WeekReadArgs.dutyMode; readWeekWatches). Mine: the slots the viewer holds. My unit: the slots a live member of the tree holds, that
// member as `people`. The org: every slot, a gap included, its holder as `people`. One row: the capability, the window, the holder's chip (My unit, The org), "Nobody
// yet" on a gap. Never a claim time, whether a holder turned up, or any figure per member.

import { readWeekWatches, type WeekWatchRow } from '../../dutyCover.js';
import { coverLink } from '../../dutyWatches.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

/** The cover's own words. */
export const WATCH_WEEK_WORDS = Object.freeze({ title: 'Watch', gap: 'Nobody yet' });

/** A week row of one slot, field by field. */
export function watchWeekRow(w: WeekWatchRow, scope: WeekScope): WeekRow {
    const row: WeekRow = {
        kind: 'watch',
        id: w.id,
        title: WATCH_WEEK_WORDS.title,
        sub: typeof w.capability === 'string' ? w.capability : '',
        at: w.startsAt,
        endsAt: w.endsAt,
        link: coverLink(w.startsAt),
        mine: w.mine,
    };
    if (w.gap) row.status = WATCH_WEEK_WORDS.gap;
    if (scope !== 'mine' && w.holderId !== null) row.people = [w.holderId];
    return row;
}

const ALL: readonly WeekScope[] = ['mine', 'unit', 'org'];

export const watchWeekAdapter: WeekAdapter = {
    kind: 'watch',
    // The cover's gate (mayReadCover), two parts: a member on duty's baseline, else the rota's keeper.
    parts: [
        { key: 'member', mirrors: { permission: 'user:toggle_duty' }, scopes: ALL },
        { key: 'keeper', mirrors: { permission: 'request:dispatch' }, otherwise: true, scopes: ALL },
    ],
    scopes: ALL,
    statements: 1,
    async read({ organizationId, viewer, scope, window, unit, cap, clientRoleId, dutyMode }) {
        if ((await dutyMode()) !== 'watches') return { rows: [], more: false, partial: false, absent: true };
        const { rows, more } = await readWeekWatches(organizationId, viewer.id, {
            scope, from: window.from, to: window.to, cap, unitIds: unit === null ? null : unit.unitIds, clientRoleId,
        });
        return { rows: rows.map((w) => watchWeekRow(w, scope)), more, partial: false };
    },
};
