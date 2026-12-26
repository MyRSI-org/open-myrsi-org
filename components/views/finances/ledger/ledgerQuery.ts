import type { LedgerCategoryFilter, LedgerCursor, LedgerEntryType, LedgerStatusFilter } from '../../../../types';
import { isLedgerCategoryFilter, isLedgerEntryType, isLedgerStatusFilter, parseLedgerSearch } from '../../../../lib/ledger';

/**
 * The Ledger's filters and how they reach the server. Every filter runs in SQL on the server (`finance_ledger`), over
 * every row, with an exact count on the same query. The same filters ride the CSV export, so "Export this view" is
 * the view.
 */
export interface LedgerFilter {
    /** An account id, as text. */
    account: string | null;
    type: LedgerEntryType | null;
    status: LedgerStatusFilter | null;
    category: LedgerCategoryFilter | null;
    /** `me`, or a member's id (the desk only: finance:approve). */
    who: 'me' | number | null;
    /** A calendar month, `YYYY-MM` (UTC). */
    month: string | null;
    /**
     * The search: reference, memo or member, trimmed (lib/ledger.ts parseLedgerSearch). The server matches it within what
     * the reader may see (lib/db/ledgerSearch.ts); it rides the address as `q=` and the export as `search`.
     */
    q: string | null;
}

export type LedgerSeed = Partial<LedgerFilter>;

export const EMPTY_LEDGER_FILTER: LedgerFilter = { account: null, type: null, status: null, category: null, who: null, month: null, q: null };

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The first and last instant of a `YYYY-MM` month in UTC, as the ISO strings the server accepts. */
export function monthRange(month: string): { from: string; to: string } | null {
    const m = MONTH_RE.exec(month);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const from = new Date(Date.UTC(y, mo, 1));
    const to = new Date(Date.UTC(y, mo + 1, 1) - 1);
    return { from: from.toISOString(), to: to.toISOString() };
}

/** The months a member may pick: this one and the eleven before it, newest first. */
export function recentMonths(now: number, count = 12): string[] {
    const d = new Date(now);
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
        const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
        out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    return out;
}

const MONTH_WORD = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
export function monthWord(month: string): string {
    const r = monthRange(month);
    return r ? MONTH_WORD.format(new Date(r.from)) : month;
}

/**
 * The `finance_ledger` params for a filter and, for an older page, the cursor the previous page returned. `limit` is the
 * reader's page size (the kit Pager's 25 / 50 / 100); the server caps it at LEDGER_PAGE_MAX and may run a page past it
 * to keep a settlement batch whole.
 */
export function ledgerParams(f: LedgerFilter, cursor?: LedgerCursor | null, limit?: number): Record<string, string | undefined> {
    const range = f.month ? monthRange(f.month) : null;
    return {
        account: f.account ?? undefined,
        type: f.type ?? undefined,
        status: f.status ?? undefined,
        category: f.category ?? undefined,
        who: f.who === null ? undefined : String(f.who),
        q: f.q ?? undefined,
        from: range?.from,
        to: range?.to,
        before: cursor?.before,
        before_id: cursor?.beforeId,
        balance: cursor?.balance !== undefined ? String(cursor.balance) : undefined,
        limit: limit !== undefined ? String(limit) : undefined,
    };
}

/** The `finance:export_csv` payload for the same filter (the export's own names). */
export function exportPayload(f: LedgerFilter, selfId: number | null): Record<string, unknown> {
    const range = f.month ? monthRange(f.month) : null;
    return {
        accountId: f.account ? Number(f.account) : undefined,
        entryType: f.type ?? undefined,
        status: f.status ?? undefined,
        category: f.category ?? undefined,
        // The ledger's who filter is the entry's counterparty, as the export's is.
        counterpartyUserId: f.who === 'me' ? selfId ?? undefined : f.who ?? undefined,
        fromDate: range?.from,
        toDate: range?.to,
        search: f.q ?? undefined,
        limit: 5000,
    };
}

/** A seed handed in from another page (the Treasury's account rows, its category bar), each value checked. */
export function filterFromSeed(seed: LedgerSeed | null | undefined): LedgerFilter {
    const f = { ...EMPTY_LEDGER_FILTER };
    if (!seed) return f;
    if (typeof seed.account === 'string' && /^[1-9][0-9]{0,9}$/.test(seed.account)) f.account = seed.account;
    if (isLedgerEntryType(seed.type)) f.type = seed.type;
    if (isLedgerStatusFilter(seed.status)) f.status = seed.status;
    if (isLedgerCategoryFilter(seed.category)) f.category = seed.category;
    if (seed.who === 'me' || (typeof seed.who === 'number' && Number.isSafeInteger(seed.who) && seed.who > 0)) f.who = seed.who;
    if (typeof seed.month === 'string' && MONTH_RE.test(seed.month)) f.month = seed.month;
    const q = parseLedgerSearch(seed.q);
    if ('q' in q && q.q !== null) f.q = q.q;
    return f;
}

/** How many filters are set (the phone's Filters button counts them). */
export const activeFilterCount = (f: LedgerFilter): number => Object.values(f).filter((v) => v !== null).length;
