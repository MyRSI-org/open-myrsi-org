// =============================================================================
// The typed treasury statement's vocabulary and wire shapes
// =============================================================================
// Pure and import-free, so the browser and the server read the same words (clientProgramBoundary). A statement is ONE per
// in-game alt: the officer types what the alt holds; the ledger's figure is the sum of every account naming that alt. A
// disagreement names one of the four reasons and is written with ONE confirmed CORRECTION by
// public.finance_file_statement (041), never by a module and never through postLedgerEntry. The reasons equal 041's
// treasury_statements_reason_check, the outcomes the words the function returns, and the note bound its 500.

/** Why the alt holds something other than the ledger says, in the order the sheet lists them. */
export type StatementReason = 'unrecorded_spend' | 'deposit_never_arrived' | 'game_reset' | 'unknown';
export const STATEMENT_REASONS: readonly StatementReason[] = Object.freeze(['unrecorded_spend', 'deposit_never_arrived', 'game_reset', 'unknown']);

export const STATEMENT_REASON_WORDS: Readonly<Record<StatementReason, string>> = Object.freeze({
    unrecorded_spend: 'Someone spent from the alt without recording it',
    deposit_never_arrived: 'A deposit was confirmed that never actually arrived',
    game_reset: 'A game wipe or patch reset the alt',
    unknown: "We don't know",
});

/** An alt's key, as 041 compares them (lower(game_handle)). */
export const altKeyOf = (handle: string): string => handle.toLowerCase();

/** Does an account count towards its alt's statement? 041's figure: an active account, or an archived one while it still holds money. */
export const accountCountsToAlt = (a: { is_active?: boolean | null; balance_cached?: number | null }): boolean =>
    a.is_active !== false || Number(a.balance_cached ?? 0) !== 0;

export function isStatementReason(value: unknown): value is StatementReason {
    return typeof value === 'string' && (STATEMENT_REASONS as readonly string[]).includes(value);
}

/**
 * What finance_file_statement answers. `no_account`: a disagreement for an alt whose every account is archived has
 * nowhere to take its correction; the sheet says to clear the archived balance first.
 */
export type StatementOutcome = 'agreed' | 'corrected' | 'refused' | 'missing' | 'drift' | 'changed' | 'waiting' | 'short' | 'no_account';
export const STATEMENT_OUTCOMES: readonly StatementOutcome[] = Object.freeze(['agreed', 'corrected', 'refused', 'missing', 'drift', 'changed', 'waiting', 'short', 'no_account']);

/** The correction's ledger note is bounded as every ledger note is (lib/ledger.ts LEDGER_NOTE_MAX; the SQL refuses past it). */
export const STATEMENT_LINE_MAX = 500;
/** A statement's close note (treasury_statements_close_note_check). */
export const STATEMENT_CLOSE_NOTE_MAX = 500;

const linePrefix = (reason: StatementReason): string => `Treasury statement · ${STATEMENT_REASON_WORDS[reason]} · `;

/** The officer's own words fit beside the longest reason, so the composed line is never past STATEMENT_LINE_MAX. */
export const STATEMENT_NOTE_MAX: number = STATEMENT_LINE_MAX - Math.max(...STATEMENT_REASONS.map((r) => linePrefix(r).length));

/**
 * The correction's ledger note: "Treasury statement · <reason> · <the officer's words>", or without words when there are
 * none. Null when the words are past STATEMENT_NOTE_MAX: the caller refuses in words, never cuts.
 */
export function composeStatementNote(reason: StatementReason, note: string | null | undefined): string | null {
    const words = (note ?? '').trim();
    if (words.length > STATEMENT_NOTE_MAX) return null;
    return words.length === 0 ? `Treasury statement · ${STATEMENT_REASON_WORDS[reason]}` : `${linePrefix(reason)}${words}`;
}

/**
 * Whether a ledger note is the line composeStatementNote wrote: how the register knows a statement's correction, since
 * 041 writes no source on it and only the statements table names the entry. Exactly one of the four reasons, nothing looser.
 */
export function isStatementNote(notes: string | null | undefined): boolean {
    if (!notes) return false;
    return STATEMENT_REASONS.some((r) => {
        const bare = `Treasury statement · ${STATEMENT_REASON_WORDS[r]}`;
        return notes === bare || notes.startsWith(`${bare} · `);
    });
}

/** One account a statement read, as finance_file_statement read it under the locks. */
export interface StatementAccountFigure {
    id: number;
    balance: number;
}

/** A treasury_statements row on the wire: camelCase of the columns, one for one, but the org (the reader's own). */
export interface TreasuryStatement {
    id: string;
    requestId: string;
    gameHandle: string;
    accounts: StatementAccountFigure[];
    entryCount: number;
    ledgerTotal: number;
    typedTotal: number;
    difference: number;
    reason: StatementReason | null;
    correctionAccountId: number | null;
    correctionEntryId: string | null;
    filedBy: number | null;
    filedAt: string;
    closedAt: string | null;
    closedBy: number | null;
    closeNote: string | null;
}

/** An alt's last statement (finance_statement_heads): the Treasury's "Last statement" line. */
export interface TreasuryStatementHead {
    handleKey: string;
    id: string;
    filedAt: string;
    difference: number;
    closedAt: string | null;
}

// ── The owed review, the checks read and the drift line ────────────────────────────────────────────────

/** The owed review of a statement that disagreed (lib/db/financeNotices.ts): its row type, subject and link. */
export const STATEMENT_REVIEW_TYPE = 'finance_statement_review';
export const statementSourceId = (statementId: string): string => `statement:${statementId}`;
export const statementLink = (statementId: string): string => `?view=finances&page=treasury&statement=${statementId}`;

/** "No drift" is said only when every account was checked this recently (the nightly check runs at 04:00). */
export const DRIFT_FRESH_HOURS = 26;
export const DRIFT_FRESH_MS = DRIFT_FRESH_HOURS * 3_600_000;

/** The open reviews the checks read lists (oldest first); the count beside them is exact. */
export const STATEMENT_REVIEW_LIST_CAP = 50;

/** A figure the server could read, or `unavailable`: the same shape as types.ts FinanceBlock. */
export type StatementBlock<T> = { state: 'ok'; data: T } | { state: 'unavailable' };

/** One account an alt's figure counts: every active account naming it, and an archived one still holding money. */
export interface FinanceCheckAccount {
    id: number;
    name: string;
    type: string;
    isActive: boolean;
    balance: number;
}

/** One in-game alt as a statement reads it (one statement per alt). */
export interface FinanceCheckAlt {
    /** As typed on its first account. */
    handle: string;
    /** Case-folded: the key the statements and their heads share. */
    handleKey: string;
    accounts: FinanceCheckAccount[];
    /** The ledger's figure: the sum of `accounts`' balances, what a statement compares the typed figure with. */
    ledgerTotal: number;
    /** What waits on the desk on any account naming the alt (a disagreement is refused while any does). */
    waiting: { entries: number; moneyIn: number; moneyOut: number };
    last: TreasuryStatementHead | null;
}

/** One account's drift stamps (041): when the nightly check last read it and, while it disagrees, its two figures. */
export interface FinanceDriftAccount {
    accountId: number;
    name: string;
    checkedAt: string | null;
    seenAt: string | null;
    cached: number | null;
    computed: number | null;
}

/**
 * The drift line. `agree` only when no account is in drift and every account was checked within DRIFT_FRESH_HOURS;
 * `drift` while any is; otherwise `unchecked`, with how many were checked and when the check last ran.
 */
export interface FinanceDriftSummary {
    verdict: 'agree' | 'drift' | 'unchecked';
    total: number;
    checked: number;
    lastCheckedAt: string | null;
    accounts: FinanceDriftAccount[];
}

/** `finance_checks`: the Treasury's statement and drift facts, each its own block. */
export interface FinanceChecks {
    alts: StatementBlock<FinanceCheckAlt[]>;
    drift: StatementBlock<FinanceDriftSummary>;
    reviews: StatementBlock<{ count: number; items: TreasuryStatement[] }>;
}

/** `finance_alt_entries`: the booked entries behind one alt's figure (the sheet's "The ledger says"). */
export interface AltEntryCount {
    handleKey: string;
    entries: number;
}

/** The drift line's facts from the accounts' stamps, as of `now`. */
export function driftSummary(accounts: readonly FinanceDriftAccount[], now: number): FinanceDriftSummary {
    let checked = 0;
    let last: number | null = null;
    let faults = 0;
    for (const a of accounts) {
        const at = a.checkedAt === null ? Number.NaN : Date.parse(a.checkedAt);
        if (Number.isFinite(at)) {
            if (now - at <= DRIFT_FRESH_MS) checked++;
            if (last === null || at > last) last = at;
        }
        if (a.seenAt !== null) faults++;
    }
    const verdict = faults > 0 ? 'drift' : accounts.length > 0 && checked === accounts.length ? 'agree' : 'unchecked';
    return { verdict, total: accounts.length, checked, lastCheckedAt: last === null ? null : new Date(last).toISOString(), accounts: [...accounts] };
}
