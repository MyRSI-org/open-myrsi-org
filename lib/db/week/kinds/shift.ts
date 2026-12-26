// The week's `shift`: the viewer's own live shift, Mine only, gated as going on duty is (action `duty:start`: user:toggle_duty,
// a Client refused by its namespace), in any duty mode but Off: in Off the kind is ABSENT, a mode that cannot be read `failed`
// (lib/db/dutyCover.ts readWeekDutyMode, once a call: WeekReadArgs.dutyMode; lib/db/duty.ts readWeekShift). One row: "On duty"
// from its start to its end, the role they went on duty as. Never another member's shift (the roster is the place for who is up
// now) and never an ended one: a week of past shifts is a presence log.

import { readWeekShift } from '../../duty.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow } from '../../../week/kinds.js';

export const SHIFT_WEEK_WORDS = Object.freeze({ title: 'On duty' });
/** The roster, where the viewer's own shift is drawn and ended. */
export const SHIFT_WEEK_LINK = '?view=roster';

export const shiftWeekAdapter: WeekAdapter = {
    kind: 'shift',
    parts: [{ key: 'own', mirrors: { action: 'duty:start' }, scopes: ['mine'] }],
    scopes: ['mine'],
    statements: 1,
    async read({ organizationId, viewer, window, nowMs, dutyMode }) {
        if ((await dutyMode()) === 'off') return { rows: [], more: false, partial: false, absent: true };
        const shift = await readWeekShift(organizationId, viewer.id, { from: window.from, to: window.to, nowMs });
        if (shift === null) return { rows: [], more: false, partial: false };
        const row: WeekRow = {
            kind: 'shift', id: shift.id, title: SHIFT_WEEK_WORDS.title, sub: typeof shift.capability === 'string' ? shift.capability : '',
            at: shift.startedAt, endsAt: shift.endsAt, link: SHIFT_WEEK_LINK, mine: true,
        };
        return { rows: [row], more: false, partial: false };
    },
};
