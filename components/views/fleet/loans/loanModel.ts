import type { FleetLoanListRow, FleetLoanView, FleetLoansView } from '../../../../types';
import { LOAN_DUE_DAYS_MAX } from '../../../../lib/fleet/loans';
import { useMemberChipRoster } from '../../../shared/ui';

/**
 * The loan screens' rules (Maintenance › Loans, Lend it, the return), pure but for the one roster hook: the order of
 * the open loans, the header's fact, the due date a picked day sends, and 1j's sentence for each return.
 */
const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** A date input's value for an instant, in the reader's own zone. */
export const dayValue = (ms: number): string => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/**
 * The due date a picked day sends: that day at the present time of day, held inside the server's 30 days (DUE_RANGE is
 * the server's; this only keeps an honest pick from being refused). Null for a day that is not one, or not ahead.
 */
export function dueAtOf(day: string, nowMs: number): string | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return null;
    const now = new Date(nowMs);
    const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), now.getHours(), now.getMinutes()).getTime();
    if (!Number.isFinite(at) || at <= nowMs) return null;
    return new Date(Math.min(at, nowMs + LOAN_DUE_DAYS_MAX * DAY_MS - 60_000)).toISOString();
}

/** The first and last day a due date may fall on: tomorrow, and 30 days from now. */
export const dueBounds = (nowMs: number) => ({ min: dayValue(nowMs + DAY_MS), max: dayValue(nowMs + LOAN_DUE_DAYS_MAX * DAY_MS - 60_000) });

/** The default due date a dialog opens on: a week on from `fromMs`, held inside the 30 days. */
export const weekOn = (fromMs: number, nowMs: number): string => dayValue(Math.min(Math.max(fromMs, nowMs) + 7 * DAY_MS, nowMs + LOAN_DUE_DAYS_MAX * DAY_MS - 60_000));

/** A member's name from the roster the chips read (never a fetch by id); null when it is not held. */
export function usePersonName(id: number | null | undefined): string | null {
    const roster = useMemberChipRoster();
    if (id === null || id === undefined) return null;
    return roster.byId.get(id)?.name ?? null;
}

export type BackAs = 'as_left' | 'needs_work' | 'did_not';

/** 1j's sentence for each choice, said once beneath it. */
export function returnSentence(choice: BackAs, borrower: string | null): string {
    const after = 'Nobody is charged, and the record just says what happened.';
    if (choice === 'needs_work') return `Needs work raises a repair against the hull and names ${borrower ?? 'the borrower'} on it. ${after}`;
    if (choice === 'did_not') return `Did not starts an insurance claim and takes the hull out of every count until it is settled. ${after}`;
    return `It goes back as it left. ${after}`;
}

/** Overdue first (the longest overdue leading), then due soonest; a carried loan with no due date last. */
export function loanOrder(rows: readonly FleetLoanListRow[]): FleetLoanListRow[] {
    const due = (l: FleetLoanView) => (l.dueAt ? Date.parse(l.dueAt) : Number.POSITIVE_INFINITY);
    return [...rows].sort((a, b) => {
        const ao = a.loan.state === 'overdue' ? 0 : 1;
        const bo = b.loan.state === 'overdue' ? 0 : 1;
        if (ao !== bo) return ao - bo;
        return due(a.loan) - due(b.loan) || a.loan.id.localeCompare(b.loan.id);
    });
}

/** "3 out · 1 overdue" from the read's exact counts; null when the open loans were not read (never a zero). */
export function loansMeta(view: FleetLoansView | null): string | null {
    if (!view || view.open.status !== 'ok') return null;
    const { out, overdue } = view.open.counts;
    if (out === 0) return 'Nothing out';
    return overdue > 0 ? `${out} out · ${overdue} overdue` : `${out} out`;
}
