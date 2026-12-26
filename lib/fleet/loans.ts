/**
 * A hull out on loan and an insurance claim. Pure.
 *
 * Every word and bound of `fleet_loans` and of `user_ships`' claim columns, and each of their CHECKs as a predicate, so a
 * writer refuses in words before the database refuses in a constraint name. tests/fleetPacketSchemaParity holds each list
 * and bound to 039 (a condition out or back is one of HULL_CONDITIONS). Who may lend, tend or borrow is
 * `lib/fleet/claim.ts`'s, never this file's.
 */
import type { HullCondition } from './condition.js';

/** fleet_loans_source_check: issued (a borrower, out at, due, the condition out) or unrecorded (a carried Lent out marker). */
export const LOAN_SOURCES = ['issued', 'unrecorded'] as const;
export type LoanSource = typeof LOAN_SOURCES[number];
export const isLoanSource = (v: unknown): v is LoanSource => typeof v === 'string' && (LOAN_SOURCES as readonly string[]).includes(v);

/** fleet_loans_return_outcome_check: how a loan ended. */
export const RETURN_OUTCOMES = ['as_left', 'needs_work', 'did_not', 'retired'] as const;
export type ReturnOutcome = typeof RETURN_OUTCOMES[number];
export const isReturnOutcome = (v: unknown): v is ReturnOutcome => typeof v === 'string' && (RETURN_OUTCOMES as readonly string[]).includes(v);

/** What the return dialog offers (retired is the retire path's, never a choice on return). */
export const RETURN_OUTCOME_WORDS: Readonly<Record<ReturnOutcome, string>> = Object.freeze({
    as_left: 'As it left',
    needs_work: 'Needs work',
    did_not: 'It did not come back',
    retired: 'Retired',
});

/** An issued loan goes out only Flyable or Needs work (fleet_lend's `hull_not_lendable`). */
export const LENDABLE_CONDITIONS: readonly HullCondition[] = Object.freeze(['flyable', 'needs_work'] as const);

/** The condition a return leaves (fleet_end_loan): as it left keeps the hull's own; a retire writes none. */
export function conditionBackOf(outcome: ReturnOutcome, conditionNow: HullCondition): HullCondition | null {
    switch (outcome) {
        case 'as_left': return conditionNow;
        case 'needs_work': return 'needs_work';
        case 'did_not': return 'destroyed';
        default: return null;
    }
}

// ── The bounds (fleet_loans' CHECKs) ─────────────────────────────────────────────

/** fleet_loans_label_check: a partner org's label (read from the directory on the server). */
export const LOAN_LABEL_MAX = 80;
/** fleet_loans_note_check: the handover note. */
export const LOAN_NOTE_MAX = 500;
/** fleet_loans_extended_check (fleet_extend_loan's `loan_extended_max`). */
export const LOAN_EXTENSIONS_MAX = 20;
/** fleet_loans_overdue_told_check: the clock's stages told (0 none, 1 the borrower and owner, 2 fleet staff too). */
export const LOAN_OVERDUE_STAGES_MAX = 2;
/** Reading 2: a loan is due within 30 days, and each extension sets a new date within 30 (the server's, not a CHECK). */
export const LOAN_DUE_DAYS_MAX = 30;

const DAY_MS = 86_400_000;

/** Free text off the wire: trimmed, 1 to `max` characters (code points), no control character; else null. */
function textOf(v: unknown, max: number): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    // eslint-disable-next-line no-control-regex
    if (s.length === 0 || Array.from(s).length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return null;
    return s;
}

/** A handover note (new lines allowed), or null when it is not one. */
export const handoverNoteOf = (v: unknown): string | null => textOf(v, LOAN_NOTE_MAX);
/** A partner's label (one line), or null when it is not one. */
export const borrowerLabelOf = (v: unknown): string | null => (typeof v === 'string' && /[\r\n]/.test(v) ? null : textOf(v, LOAN_LABEL_MAX));

/**
 * A due date off the wire against `nowMs`: null when it is after now and at most LOAN_DUE_DAYS_MAX days ahead; else
 * 'invalid' (unreadable), 'past' (now or before: fleet_lend's `loan_terms`) or 'too_far'.
 */
export function dueAtProblem(dueAt: unknown, nowMs: number): 'invalid' | 'past' | 'too_far' | null {
    if (typeof dueAt !== 'string') return 'invalid';
    const t = Date.parse(dueAt);
    if (!Number.isFinite(t)) return 'invalid';
    if (t <= nowMs) return 'past';
    if (t - nowMs > LOAN_DUE_DAYS_MAX * DAY_MS) return 'too_far';
    return null;
}

// ── The shape rules (fleet_loans' row CHECKs, one predicate each) ────────────────

/** The columns the shape rules read (a fleet_loans row, or a write about to become one). */
export interface LoanShape {
    organization_id: string;
    source: string;
    borrower_user_id: number | null;
    borrower_org_id: string | null;
    borrower_guest_user_id: number | null;
    borrower_label: string | null;
    alliance_term_id: string | null;
    issued_at: string | null;
    due_at: string | null;
    condition_out: string | null;
    returned_at: string | null;
    returned_by: number | null;
    return_outcome: string | null;
    condition_back: string | null;
}

const instant = (v: string | null): number => (v === null ? Number.NaN : Date.parse(v));

/** True when the row satisfies it. */
export const LOAN_SHAPE_RULES: Readonly<Record<string, (r: LoanShape) => boolean>> = Object.freeze({
    fleet_loans_one_borrower: (r: LoanShape) => r.borrower_user_id === null || r.borrower_org_id === null,
    fleet_loans_guest_needs_org: (r: LoanShape) => r.borrower_guest_user_id === null || r.borrower_org_id !== null,
    fleet_loans_org_label_pair: (r: LoanShape) => (r.borrower_org_id === null) === (r.borrower_label === null),
    fleet_loans_partner_not_self: (r: LoanShape) => r.borrower_org_id === null || r.borrower_org_id !== r.organization_id,
    fleet_loans_term_needs_org: (r: LoanShape) => r.alliance_term_id === null || r.borrower_org_id !== null,
    fleet_loans_issued_shape: (r: LoanShape) => r.source !== 'issued' || (r.issued_at !== null && r.due_at !== null && r.condition_out !== null),
    fleet_loans_due_after_issue: (r: LoanShape) => r.due_at === null || r.issued_at === null || instant(r.due_at) > instant(r.issued_at),
    fleet_loans_returned_pair: (r: LoanShape) => (r.returned_at === null) === (r.return_outcome === null),
    fleet_loans_returned_by_when_returned: (r: LoanShape) => r.returned_by === null || r.returned_at !== null,
    fleet_loans_condition_back_when_returned: (r: LoanShape) => r.condition_back === null || r.returned_at !== null,
});

/** The first rule a loan row breaks (its constraint name), or null when it keeps them all. */
export function loanShapeProblem(r: LoanShape): string | null {
    for (const [name, ok] of Object.entries(LOAN_SHAPE_RULES)) if (!ok(r)) return name;
    return null;
}

// ── Reading a loan ───────────────────────────────────────────────────────────────

export type LoanState = 'out' | 'overdue' | 'returned';
export const LOAN_STATE_WORDS: Readonly<Record<LoanState, string>> = Object.freeze({ out: 'Out', overdue: 'Overdue', returned: 'Returned' });

/** Returned, overdue (an open loan past its due date) or out. A carried loan with no due date is never overdue. */
export function loanStateOf(l: { returned_at: string | null; due_at: string | null }, nowMs: number): LoanState {
    if (l.returned_at !== null) return 'returned';
    return l.due_at !== null && instant(l.due_at) < nowMs ? 'overdue' : 'out';
}

/** An unrecorded loan's "out since": a carried Lent out marker never had one. */
export const OUT_SINCE_NOT_RECORDED = 'Out since: not recorded';

// ── The insurance claim (user_ships' claim columns) ─────────────────────────────

/** user_ships_insurance_shape: a due date only with an opening, an opening only on a destroyed hull. */
export function insuranceShapeOk(s: { insurance_opened_at: string | null; insurance_due_at: string | null; condition: string | null }): boolean {
    return (s.insurance_due_at === null || s.insurance_opened_at !== null)
        && (s.insurance_opened_at === null || s.condition === 'destroyed');
}

/** The org's claim timer (`settings` key `fleetConfig` → `{ claimDays }`): 1 to 90 days, or absent (each claim settled by hand). */
export const CLAIM_DAYS_MIN = 1;
export const CLAIM_DAYS_MAX = 90;

/** A stored or sent claim timer: a whole number of days within the bound, else null (no timer). */
export const claimDaysOf = (v: unknown): number | null =>
    (typeof v === 'number' && Number.isInteger(v) && v >= CLAIM_DAYS_MIN && v <= CLAIM_DAYS_MAX ? v : null);

/** A loan's overdue stages (fleet_loans.overdue_told): 1 once its due date passes, 2 on day three (the clock's claims). */
export const LOAN_STAFF_STAGE_DAYS = 3;
