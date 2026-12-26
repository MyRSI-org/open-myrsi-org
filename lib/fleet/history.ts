/**
 * A hull's signed history. Pure: the kinds 020's CHECK holds and the label rule. One line a change, additive, with who
 * did it; labels are snapshots, never a key, and never a name: a line says what happened, its actor column says who.
 */
import type { ReturnOutcome } from './loans.js';

export const HULL_EVENT_KINDS = [
    'registered', 'claim', 'condition', 'berth', 'cover', 'lent', 'storage', 'name', 'booked', 'released', 'flown', 'retired',
    'loan', 'repair', 'insurance',
] as const;
export type HullEventKind = typeof HULL_EVENT_KINDS[number];

export const HULL_EVENT_LABEL_MAX = 80;

export const isHullEventKind = (v: unknown): v is HullEventKind =>
    typeof v === 'string' && (HULL_EVENT_KINDS as readonly string[]).includes(v);

/** A snapshot label: trimmed, cut to 80 characters (by code point), empty → null. */
export function eventLabel(v: string | null | undefined): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    if (!s) return null;
    const chars = Array.from(s);
    return chars.length > HULL_EVENT_LABEL_MAX ? `${chars.slice(0, HULL_EVENT_LABEL_MAX - 1).join('')}…` : s;
}

/** A page of a hull's history. */
export const HULL_HISTORY_PAGE = 50;

// ── 039's lines: fixed, name-free labels (from → to) ─────────────────────────────

/** A loan line (kind 'loan'), as fleet_lend and fleet_extend_loan write it. */
export const LOAN_LINE_LABELS = Object.freeze({
    /** fleet_lend: from. */
    here: 'Here',
    /** fleet_lend: to, an issued loan; fleet_extend_loan and fleet_end_loan: from. */
    lent: 'Lent',
    /** fleet_lend: to, an unrecorded loan (a carried Lent out marker). */
    lentOut: 'Lent out',
    /** fleet_extend_loan: to, a carried loan's borrower named. */
    borrowerRecorded: 'Borrower recorded',
    /** fleet_extend_loan: to, a new due date. */
    extended: 'Extended',
});

/** fleet_end_loan: the to label per outcome (from 'Lent'). */
export const RETURN_LINE_LABELS: Readonly<Record<ReturnOutcome, string>> = Object.freeze({
    as_left: 'Returned',
    needs_work: 'Returned · needs work',
    did_not: 'Not returned',
    retired: 'Retired',
});

/** A repair line: raised, taken in hand, closed, withdrawn. */
export const REPAIR_LINE_LABELS = Object.freeze({
    raised: 'Repair raised',
    inHand: 'Repair in hand',
    closed: 'Repaired',
    withdrawn: 'Repair withdrawn',
});

/** An insurance line: opened on Destroyed, settled (by its timer or by hand), cleared. */
export const INSURANCE_LINE_LABELS = Object.freeze({
    opened: 'Claim open',
    settled: 'Claim settled',
    cleared: 'Claim cleared',
});
