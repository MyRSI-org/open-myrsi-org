/**
 * Foundation 04 — the treasury spine's vocabulary.
 *
 * Widening a list means re-adding its constraint under the same name in a new migration, never an edit of
 * an old one.
 */
import type { OperationCostCategory } from '../types.js';
import { isNotificationSourceId } from './notificationSpine.js';

/** Ten fixed categories, five in and four out, and CORRECTION either way. NULL = Unsorted. */
export const LEDGER_CATEGORIES_IN = ['op_earnings', 'cargo_sale', 'contract', 'dues_gifts', 'fine'] as const;
export const LEDGER_CATEGORIES_OUT = ['payout', 'repairs', 'insurance', 'kit_supply'] as const;
export const LEDGER_CATEGORIES = [...LEDGER_CATEGORIES_IN, ...LEDGER_CATEGORIES_OUT, 'correction'] as const;
export type LedgerCategory = typeof LEDGER_CATEGORIES[number];

export const LEDGER_CATEGORY_WORDS: Readonly<Record<LedgerCategory, string>> = {
    op_earnings: 'OP EARNINGS',
    cargo_sale: 'CARGO SALE',
    contract: 'CONTRACT',
    dues_gifts: 'DUES & GIFTS',
    fine: 'FINE',
    payout: 'PAYOUT',
    repairs: 'REPAIRS',
    insurance: 'INSURANCE',
    kit_supply: 'KIT & SUPPLY',
    correction: 'CORRECTION',
};
/** An entry with no category is shown as Unsorted, never back-filled by guesswork. */
export const LEDGER_UNSORTED_WORD = 'UNSORTED';

export const isLedgerCategory = (v: unknown): v is LedgerCategory =>
    typeof v === 'string' && (LEDGER_CATEGORIES as readonly string[]).includes(v);

/** Which sign a category's amount must carry (the 010 sign CHECK mirrors this). */
export function ledgerCategoryDirection(category: LedgerCategory): 'in' | 'out' | 'either' {
    if ((LEDGER_CATEGORIES_IN as readonly string[]).includes(category)) return 'in';
    if ((LEDGER_CATEGORIES_OUT as readonly string[]).includes(category)) return 'out';
    return 'either';
}

/**
 * The ONE code list a ledger entry's source is checked against. The operations word is the notification spine's noun
 * (`operation`), so a ledger row and a notice about the same op share one subject pair. The other six are as the owner
 * listed them; `hr_case` is People Ops'.
 */
export const LEDGER_SOURCES = ['operation', 'fleet', 'logistics', 'blueprint', 'request', 'marketplace', 'government', 'hr_case'] as const;
export type LedgerSource = typeof LEDGER_SOURCES[number];

export const isLedgerSource = (v: unknown): v is LedgerSource =>
    typeof v === 'string' && (LEDGER_SOURCES as readonly string[]).includes(v);

/** A subject id is the spine's shape: text, `^[A-Za-z0-9:_.-]{1,128}$` (the 010 CHECK repeats it). */
export const isLedgerSourceId = (v: unknown): v is string => isNotificationSourceId(v);
export const LEDGER_SOURCE_ID_PATTERN = '^[A-Za-z0-9:_.-]{1,128}$';

/**
 * The six statuses. `receivable` is money a module expects to come in: it moves no balance and no
 * available figure. `collected` is a receivable whose payment claim was approved.
 */
export const LEDGER_STATUSES = ['pending', 'confirmed', 'rejected', 'reversed', 'receivable', 'collected'] as const;
/** The booked set: the rows `balance_cached` sums (a reversed original stays booked beside its −x row). */
export const LEDGER_BOOKED_STATUSES = ['confirmed', 'reversed'] as const;

/**
 * An operation's six cost words, mapped in code to the nine. `other` and any word the unvalidated
 * column may hold map to null — Unsorted, never guessed.
 */
export const OP_COST_TO_LEDGER_CATEGORY: Readonly<Record<OperationCostCategory, LedgerCategory | null>> = {
    fuel: 'kit_supply',
    supplies: 'kit_supply',
    consumables: 'kit_supply',
    repairs: 'repairs',
    crew: 'payout',
    other: null,
};

export function ledgerCategoryForOpCost(word: unknown): LedgerCategory | null {
    if (typeof word !== 'string') return null;
    return Object.prototype.hasOwnProperty.call(OP_COST_TO_LEDGER_CATEGORY, word)
        ? OP_COST_TO_LEDGER_CATEGORY[word as OperationCostCategory]
        : null;
}

// ---------------------------------------------------------------------------
// The bounds on free text and the filter vocabulary the treasury reads take.
// ---------------------------------------------------------------------------

/**
 * Every free-text field on a ledger write is REFUSED past its bound, never cut (an authed body may be 10 MB, and one
 * claim's text rides every member's ledger page and the CSV). The memo is the in-game transfer reference; notes and
 * every reason (withdrawal, adjustment, decline, reversal, transfer) are a sentence or two; a counterparty named in text
 * is a name. lib/db/ledgerSpine.ts re-exports the note and counterparty bounds from here: one pair for hand-written and
 * module entries alike.
 */
export const LEDGER_MEMO_MAX = 40;
export const LEDGER_NOTE_MAX = 500;
export const LEDGER_COUNTERPARTY_TEXT_MAX = 100;

/** Said when an adjustment was sent to be applied and what became of it could not be read: never called a failure. */
export const ADJUSTMENT_UNREAD = 'The adjustment may have been applied. Look at the ledger before recording it again.';

/** The four account types and an account's name bound. */
export const TREASURY_ACCOUNT_TYPES = ['general', 'reserve', 'project', 'ops'] as const;
export const TREASURY_ACCOUNT_NAME_MAX = 60;
export const TREASURY_ACCOUNT_DESCRIPTION_MAX = 500;
export const isTreasuryAccountType = (v: unknown): v is typeof TREASURY_ACCOUNT_TYPES[number] =>
    typeof v === 'string' && (TREASURY_ACCOUNT_TYPES as readonly string[]).includes(v);

/** The five entry types (the treasury_ledger_entries.entry_type CHECK). */
export const LEDGER_ENTRY_TYPES = ['deposit', 'withdrawal', 'transfer', 'payout', 'adjustment'] as const;
export const isLedgerEntryType = (v: unknown): v is typeof LEDGER_ENTRY_TYPES[number] =>
    typeof v === 'string' && (LEDGER_ENTRY_TYPES as readonly string[]).includes(v);
export const isLedgerStatus = (v: unknown): v is typeof LEDGER_STATUSES[number] =>
    typeof v === 'string' && (LEDGER_STATUSES as readonly string[]).includes(v);

/** The ledger read's status filter: one status, or `booked` (LEDGER_BOOKED_STATUSES). */
export const isLedgerStatusFilter = (v: unknown): v is typeof LEDGER_STATUSES[number] | 'booked' =>
    v === 'booked' || isLedgerStatus(v);
/** The ledger read's category filter: one of the ten, or `unsorted`. */
export const isLedgerCategoryFilter = (v: unknown): v is LedgerCategory | 'unsorted' =>
    v === 'unsorted' || isLedgerCategory(v);

/**
 * A member's own hand-made request, by the facts the server wrote on it: a deposit or a withdrawal they submitted for
 * themselves. One recorded in someone else's name, a module's or a settlement's line, a receivable's payment claim (it
 * names its receivable) and a transfer leg are none of theirs to take back.
 */
export function isOwnMoneyRequest(
    e: { entryType: string; source: string | null; relatedEntryId: string | null; transferGroupId: string | null; createdByUserId: number; counterpartyUserId: number | null },
): boolean {
    return (e.entryType === 'deposit' || e.entryType === 'withdrawal')
        && !e.source && !e.relatedEntryId && !e.transferGroupId
        && typeof e.createdByUserId === 'number' && e.createdByUserId === e.counterpartyUserId;
}

/** The reason the server writes when a member withdraws their own request (finance_reject_entry appends it to the notes). */
export const MEMBER_WITHDRAWAL_NOTE = 'Withdrawn by the member.';

/**
 * Where a treasury notice opens. Owed work for the approvers opens the desk; a notice about the member's own money
 * (confirmed, declined, paid, settled) opens My money, which they can read under either preset (a member without
 * finance:view still opens My money). Both are 1c addresses (lib/notificationSpine.ts isNotificationLink).
 */
export const FINANCE_DESK_LINK = '?view=finances&page=desk';
export const FINANCE_MY_MONEY_LINK = '?view=finances&page=money';

/**
 * What a Finances address needs beyond the nav gate (which any non-Client member passes, for My money), mirroring the
 * shell (FinancesView, shell/financePages.ts); My money needs nothing more; one member's money is finance:approve's
 * alone (it reads on its own path); every other page is the treasury's, so finance:view, plus the page's own
 * permission (the desk's approve, Accounts & rules' manage). A link the reader cannot open would land them somewhere
 * else, so a server-side reader of a link (releaseLinkOpensFor) drops it.
 */
export function financeAddressPermissions(page: string | null): readonly string[] {
    switch (page) {
        case 'money': return [];
        case 'member': return ['finance:approve'];
        case 'desk': return ['finance:view', 'finance:approve'];
        case 'accounts': return ['finance:view', 'finance:manage'];
        default: return ['finance:view'];
    }
}

/** The notice types about a member's own money: each opens My money. */
const OWN_MONEY_NOTICE_TYPES: ReadonlySet<string> = new Set(['finance_confirmed', 'finance_paid', 'finance_rejected', 'finance_settled']);

/** The record no longer shows money, so those open My money. Every other link is returned unchanged. */
export function currentNoticeLink(link: string | null, type: string | null | undefined): string | null {
    if ((link === '?view=me' || link === 'me') && typeof type === 'string' && OWN_MONEY_NOTICE_TYPES.has(type)) return FINANCE_MY_MONEY_LINK;
    return link;
}

/**
 * The ledger search (build it within each viewer's redaction): the entry's reference (the memo), its notes and the
 * member it names, as typed. Refused past this many characters, never cut, and refused when it carries a control
 * character. The server matches it in SQL (lib/db/ledgerSearch.ts).
 */
export const LEDGER_SEARCH_MAX = 80;
export const LEDGER_SEARCH_TOO_LONG = `Keep the search to ${LEDGER_SEARCH_MAX} characters.`;
/** A search off the desk judges at most this many of the operations the ledger names, the most recent. */
export const LEDGER_SEARCH_OPERATIONS_CAP = 500;
/** Said when it stopped there (the gap `operations`). */
export const LEDGER_SEARCH_OPERATIONS_WORDS = `Searched the latest ${LEDGER_SEARCH_OPERATIONS_CAP} operations.`;
export const LEDGER_SEARCH_NOT_TEXT = 'Search with plain text.';
/** A member past the server's searches a minute (lib/authRateLimit.ts ledgerSearchLimiter): a 429 in these words. */
export const LEDGER_SEARCH_RATE_LIMITED = 'Too many searches in a minute. Wait a moment, then search again.';
// eslint-disable-next-line no-control-regex
const SEARCH_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/** The search as the server takes it: trimmed, null when empty, or the refusal in words (a 400). */
export function parseLedgerSearch(raw: unknown): { q: string | null } | { problem: 'q'; message: string } {
    if (raw === undefined || raw === null) return { q: null };
    if (typeof raw !== 'string' || SEARCH_CONTROL_RE.test(raw)) return { problem: 'q', message: LEDGER_SEARCH_NOT_TEXT };
    const q = raw.trim();
    if (Array.from(q).length > LEDGER_SEARCH_MAX) return { problem: 'q', message: LEDGER_SEARCH_TOO_LONG };
    return { q: q === '' ? null : q };
}

/** A ledger page holds at most this many rows (before a batch at its end is completed). */
export const LEDGER_PAGE_MAX = 200;
/** The member's own entries, one page. */
export const MY_LEDGER_PAGE = 25;
