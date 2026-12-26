// The week's `loan`: an open issued loan on its due date. Mine through My hangar's two reads (subset `fleet_hangar`:
// fleet:manage_own, the Fleet switch, never a Client), each its own part: Out on loan (the viewer's own hulls) and Lent to you
// (lib/db/fleetReads.ts readWeekLoansOut, readWeekLentToYou); one that fails makes the kind partial beside the other, both
// failing is `failed`. The org through the officers' list (subset `fleet_loans`: fleet:manage), windowed in SQL
// (readWeekLoans). One point row: "Due back: Albatross", Overdue once past it. A loan overdue before the week is carried on the
// current week's first day, never on a past or a future week. Never the borrower, a partner's members or the condition notes.

import { readWeekLoans, readWeekLoansOut, readWeekLentToYou, type WeekLoan } from '../../fleetReads.js';
import { hullWeekLink, hullWeekName } from './booking.js';
import { pgCodeOf } from '../../search/text.js';
import { log as baseLog } from '../../../log.js';
import type { WeekAdapter, WeekWindow } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

const log = baseLog.child({ module: 'db.week' });

export const LOAN_WEEK_WORDS = Object.freeze({
    due: (hull: string) => `Due back: ${hull}`,
    out: 'Lent out',
    lent: 'Lent to you',
    overdue: 'Overdue',
});

/** The week holds the current instant (the carried overdue loans are its alone). */
export const isCurrentWeek = (w: WeekWindow, nowMs: number): boolean => nowMs >= w.startsMs && nowMs < w.endsMs;

/**
 * Where a loan sits in the week: on its due date when that falls inside it; on the current week's first day when it fell due
 * before the week (still out, so overdue); anywhere else, nowhere (a loan with no due date included).
 */
export function loanWeekAt(dueAt: string | null, w: WeekWindow, nowMs: number): string | null {
    const due = typeof dueAt === 'string' ? Date.parse(dueAt) : NaN;
    if (!Number.isFinite(due)) return null;
    if (due >= w.startsMs && due < w.endsMs) return new Date(due).toISOString();
    if (due < w.startsMs && isCurrentWeek(w, nowMs)) return w.from;
    return null;
}

/** A week row of one loan, field by field, or null when it has no place in this week. */
export function loanWeekRow(l: WeekLoan, side: 'out' | 'lent', w: WeekWindow, nowMs: number, scope: WeekScope): WeekRow | null {
    const at = loanWeekAt(l.loan.dueAt, w, nowMs);
    if (at === null) return null;
    const row: WeekRow = {
        kind: 'loan',
        id: l.loan.id,
        title: LOAN_WEEK_WORDS.due(hullWeekName(l.hull)),
        sub: side === 'lent' ? LOAN_WEEK_WORDS.lent : LOAN_WEEK_WORDS.out,
        at,
        endsAt: null,
        link: hullWeekLink(l.hull.id),
        mine: scope === 'mine' || l.hull.mine,
    };
    if (l.loan.state === 'overdue') row.status = LOAN_WEEK_WORDS.overdue;
    return row;
}

const MINE: readonly WeekScope[] = ['mine'];
const ORG: readonly WeekScope[] = ['org'];

/** One part's read, alone: its loans, or null when it did not answer (logged by its code, never its words). */
async function part(organizationId: string, key: string, read: () => Promise<WeekLoan[]>): Promise<WeekLoan[] | null> {
    try {
        return await read();
    } catch (err) {
        log.warn('week: a part did not answer', { organizationId, kind: 'loan', part: key, code: pgCodeOf(err) });
        return null;
    }
}

export const loanWeekAdapter: WeekAdapter = {
    kind: 'loan',
    parts: [
        { key: 'out', mirrors: { subset: 'fleet_hangar' }, scopes: MINE },
        { key: 'lent', mirrors: { subset: 'fleet_hangar' }, scopes: MINE },
        { key: 'all', mirrors: { subset: 'fleet_loans' }, scopes: ORG },
    ],
    scopes: ['mine', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, clientRoleId, nowMs }) {
        const rows: WeekRow[] = [];
        const add = (loans: readonly WeekLoan[], side: 'out' | 'lent') => {
            for (const l of loans) {
                const row = loanWeekRow(l, side, window, nowMs, scope);
                if (row !== null && !rows.some((r) => r.id === row.id)) rows.push(row);
            }
        };
        if (scope === 'org') {
            if (parts.includes('all')) {
                add(await readWeekLoans(organizationId, viewer, { from: window.from, to: window.to, carry: isCurrentWeek(window, nowMs), clientRoleId, nowMs }), 'out');
            }
            return { rows, more: false, partial: false };
        }
        let asked = 0;
        let unread = 0;
        const ask = { clientRoleId, nowMs };
        for (const [key, side, read] of [
            ['out', 'out', () => readWeekLoansOut(organizationId, viewer, ask)],
            ['lent', 'lent', () => readWeekLentToYou(organizationId, viewer, ask)],
        ] as const) {
            if (!parts.includes(key)) continue;
            asked++;
            const got = await part(organizationId, key, read);
            if (got === null) { unread++; continue; }
            add(got, side);
        }
        // Both parts unread is the kind's failure (never an empty week); one unread is partial beside the other.
        if (asked > 0 && unread === asked) throw new Error('the loan parts did not answer');
        return { rows, more: false, partial: unread > 0 };
    },
};
