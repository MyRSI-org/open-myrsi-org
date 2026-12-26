// The week's `operation`: the operations inside the week this viewer reads in FULL, gated as the board is (subset `operations`:
// operations:view, the Operations switch, never a Client), read in two phases with the gate in both (lib/db/opSearch.ts
// readWeekOperations). Mine is what the viewer commands, deputises, is on the roster of or holds a seat on, each a fact in SQL
// before the cut; My unit the operations a live member of the tree is on the roster of; The org every operation the board gives
// the viewer in full, the accepted joint ones included. One row: the name, the window, the status word, and in Mine the
// viewer's part ("Your seat: Albatross, pilot" from their own seat); in My unit the tree's members on its roster. Never a PIN
// stub, a pending invitation, the brief, the commander's notes, the join code, another member's seat, the open seats, a
// readiness figure or a money field.

import { readWeekOperations, type WeekOperation } from '../../opSearch.js';
import { isClassifiedOperation } from '../../../operations/classified.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

/** The viewer's part, in the board's words. */
const PART_WORDS = Object.freeze({ command: 'Commanding', deputy: 'Deputy', roster: 'On the roster' });

const seatWords = (seat: { label: string; element: string | null }): string =>
    `Your seat: ${seat.element ? `${seat.element}, ${seat.label}` : seat.label}`;

/** A week row of one operation: its own times (scheduled, else active), field by field. Null when it has no time to sit on. */
export function operationWeekRow(w: WeekOperation, scope: WeekScope): WeekRow | null {
    const op = w.op;
    const scheduled = typeof op.scheduledStart === 'string' && op.scheduledStart !== '';
    const at = scheduled ? op.scheduledStart : op.activeStartTime;
    if (typeof at !== 'string' || at === '') return null;
    const end = scheduled ? op.scheduledEnd : op.activeEndTime;
    let sub = '';
    if (scope === 'mine') {
        if (w.part === null) return null;
        sub = w.part === 'seat' ? (w.seat ? seatWords(w.seat) : '') : PART_WORDS[w.part];
    }
    const row: WeekRow = {
        kind: 'operation',
        id: op.id,
        title: typeof op.name === 'string' ? op.name : '',
        sub,
        at,
        endsAt: typeof end === 'string' && end !== '' ? end : null,
        link: `?view=operation-detail&operation=${op.id}`,
        mine: w.part !== null,
        status: op.status,
    };
    if (scope === 'unit' && w.people.length > 0) row.people = [...w.people];
    if (isClassifiedOperation(op)) row.classified = true;
    return row;
}

export const operationWeekAdapter: WeekAdapter = {
    kind: 'operation',
    parts: [{ key: 'board', mirrors: { subset: 'operations' }, scopes: ['mine', 'unit', 'org'] }],
    scopes: ['mine', 'unit', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, unit, cap, clientRoleId }) {
        const { ops, more, partial } = await readWeekOperations(organizationId, viewer, {
            scope, from: window.from, to: window.to, cap, unitIds: unit === null ? null : unit.unitIds, clientRoleId,
        });
        const rows: WeekRow[] = [];
        for (const w of ops) {
            const row = operationWeekRow(w, scope);
            if (row !== null) rows.push(row);
        }
        return { rows, more, partial };
    },
};
