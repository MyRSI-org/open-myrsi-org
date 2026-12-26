/**
 * Foundation 04 — how a ledger row reads, and which rows the treasury desk shows. Pure: no
 * React, no supabase, so it compiles under both tsconfigs and is tested without a provider.
 *
 * The privacy rules here: an operation is NAMED only from the viewer's own op list (the clearance-
 * and marker-gated read), never from the ledger, which carries the op's id and nothing else. When the
 * viewer may not see the op, the server withholds the op link, the payee and the batch id and flags
 * the row `operationWithheld`; such a row reads as restricted, never as deleted, and never names its
 * creator in the payee's place.
 */
import type { FinancesOverview, LedgerEntry, LedgerEntryPage, LedgerEntryStatus } from '../types.js';
import { LEDGER_CATEGORY_WORDS, LEDGER_UNSORTED_WORD, type LedgerSource } from './ledger.js';
import { isStatementNote } from './treasuryStatements.js';

/** The status words a member reads. */
export const LEDGER_STATUS_WORDS: Readonly<Record<LedgerEntryStatus, string>> = {
    pending: 'Pending',
    confirmed: 'Confirmed',
    rejected: 'Rejected',
    reversed: 'Reversed',
    receivable: 'Awaiting payment',
    collected: 'Collected',
};

/** A row's status word: a request its own member took back is Withdrawn, never Rejected (nobody turned it down). */
export const ledgerStatusWord = (e: Pick<LedgerEntry, 'status' | 'withdrawnByMember'>): string =>
    (e.withdrawnByMember ? 'Withdrawn' : LEDGER_STATUS_WORDS[e.status]);

/**
 * The category word, or Unsorted for an entry that has none. A transfer leg has no category by
 * construction (the 010 CHECK) and moves nothing in or out of the org, so it gets no word.
 */
export function ledgerCategoryWord(entry: Pick<LedgerEntry, 'category' | 'entryType'>): string | null {
    if (entry.entryType === 'transfer') return null;
    return entry.category ? LEDGER_CATEGORY_WORDS[entry.category] : LEDGER_UNSORTED_WORD;
}

const MODULE_WORDS: Readonly<Record<Exclude<LedgerSource, 'operation'>, string>> = {
    fleet: 'Fleet',
    logistics: 'Logistics',
    blueprint: 'Blueprints',
    request: 'Requests',
    marketplace: 'Marketplace',
    government: 'Government',
    hr_case: 'People Ops',
};

/** An op the viewer may see whose name is not in their op list (that list holds the newest 100). */
export const LEDGER_SOURCE_UNLISTED_OPERATION = 'An earlier operation';
/** The server withheld the op this row belongs to (`operationWithheld`). */
export const LEDGER_SOURCE_WITHHELD_OPERATION = 'A restricted operation';
export const LEDGER_SOURCE_DELETED_OPERATION = 'An operation that has since been deleted';

export interface LedgerSourceContext {
    /** The op's name when it is in the viewer's own op list; anything else means "not listed". */
    operationName?: (operationUuid: string) => string | null | undefined;
}

/**
 * What produced an entry, in plain words, or null for a hand-written one. A withheld op reads as
 * restricted (its link is gone, so it must not read as deleted); an operation is named only when
 * the viewer's own op list holds it; a purged op (the FK cleared `operation_uuid`, the source id
 * stays) says so.
 */
export function describeLedgerSource(
    entry: Pick<LedgerEntry, 'source' | 'operationUuid' | 'operationWithheld'>,
    ctx: LedgerSourceContext = {},
): string | null {
    if (entry.operationWithheld === true) return LEDGER_SOURCE_WITHHELD_OPERATION;
    if (!entry.source) return null;
    if (entry.source !== 'operation') return MODULE_WORDS[entry.source] ?? null;
    if (!entry.operationUuid) return LEDGER_SOURCE_DELETED_OPERATION;
    const name = ctx.operationName?.(entry.operationUuid);
    return typeof name === 'string' && name.trim() ? name.trim() : LEDGER_SOURCE_UNLISTED_OPERATION;
}

export interface LedgerRowLabels {
    /** The row's bold line: the payee or payer, else what produced the row, else who wrote it by hand. */
    party: string;
    /** What produced the row, shown under the party; null when there is none or the party line says it. */
    source: string | null;
    /** The server withheld the operation this row belongs to. */
    withheld: boolean;
}

type LabelledEntry = Pick<
    LedgerEntry,
    'source' | 'operationUuid' | 'operationWithheld' | 'counterparty' | 'counterpartyText' | 'createdBy'
>;

/**
 * Who a ledger row is about. A row an operation or a module wrote with no payee or payer of its
 * own names what produced it: its creator (for a settlement, the settler) neither paid nor was
 * paid. A withheld row keeps a payee only when the server sent one (the viewer's own payout).
 */
export function ledgerRowLabels(entry: LabelledEntry, ctx: LedgerSourceContext = {}): LedgerRowLabels {
    const withheld = entry.operationWithheld === true;
    const source = describeLedgerSource(entry, ctx);
    const named = entry.counterparty?.name || entry.counterpartyText || null;
    if (named) return { party: named, source, withheld };
    if (source) return { party: source, source: null, withheld };
    return { party: entry.createdBy?.name || 'Unknown', source: null, withheld };
}

/**
 * A confirmed entry can be reversed, except:
 * - a transfer leg: a transfer is corrected by a transfer back;
 * - a correction of a sourced row (an op payout, a receivable's claim): its first reversal is final,
 *   and the server refuses the rest (`ledger_reversal_final`). The client cannot see what the
 *   original was, so it hides Reverse on every correction that carries a source;
 * - a row whose operation is withheld from the viewer.
 */
export function ledgerEntryReversible(
    entry: Pick<LedgerEntry, 'status' | 'entryType' | 'relatedEntryId' | 'source' | 'operationWithheld' | 'notes'>,
): boolean {
    if (entry.status !== 'confirmed' || entry.entryType === 'transfer') return false;
    if (entry.entryType === 'adjustment' && entry.relatedEntryId && entry.source) return false;
    // 041: a statement's correction is final (the next statement corrects it), so no Reverse is offered for the server to refuse.
    if (entry.entryType === 'adjustment' && isStatementNote(entry.notes)) return false;
    return entry.operationWithheld !== true;
}

// ---------------------------------------------------------------------------
// The desk
// ---------------------------------------------------------------------------

export interface DeskVerbs {
    approve: string;
    reject: string;
    confirmTitle: string;
    confirmMessage: string;
    confirmText: string;
    declineTitle: string;
    declinePlaceholder: string;
}

type DeskEntry = Pick<
    LedgerEntry,
    'entryType' | 'amount' | 'memo' | 'counterparty' | 'counterpartyText' | 'createdBy' | 'source' | 'operationWithheld'
>;

/** The desk's words for one pending entry. */
export function deskVerbs(entry: DeskEntry): DeskVerbs {
    const amount = `${Math.abs(entry.amount).toLocaleString()} aUEC`;
    const named = entry.counterparty?.name || entry.counterpartyText || null;
    if (entry.entryType === 'deposit') {
        // A hand-written claim comes from whoever wrote it; a sourced row's creator did not pay it in.
        const sourced = !!entry.source || entry.operationWithheld === true;
        const from = named || (sourced ? null : entry.createdBy?.name) || null;
        return {
            approve: 'Matched',
            reject: 'Not there',
            confirmTitle: 'Mark deposit matched',
            confirmMessage: `Confirm ${amount}${from ? ` from ${from}` : ''} has reached the org's in-game account.`
                + (entry.memo ? ` Reference ${entry.memo}.` : ''),
            confirmText: 'Matched',
            declineTitle: 'Not there',
            declinePlaceholder: 'What did not match in game',
        };
    }
    if (entry.entryType === 'withdrawal' || entry.entryType === 'payout') {
        const noun = entry.entryType === 'payout' ? 'payout' : 'withdrawal';
        return {
            approve: "I've paid it",
            reject: 'Decline',
            confirmTitle: `Mark ${noun} paid`,
            confirmMessage: `Confirm you have sent ${amount}${named ? ` to ${named}` : ''} in game.`,
            confirmText: 'I have paid this',
            declineTitle: `Decline ${noun}`,
            declinePlaceholder: 'Why it will not be paid',
        };
    }
    return {
        approve: 'Confirm',
        reject: 'Reject',
        confirmTitle: 'Confirm entry',
        confirmMessage: `Confirm ${amount}.`,
        confirmText: 'Confirm',
        declineTitle: 'Reject entry',
        declinePlaceholder: 'Reason',
    };
}

export interface DeskView {
    /** Every pending entry the desk can show, oldest first. */
    entries: LedgerEntry[];
    /** How many entries are pending in all. */
    total: number;
    /** The list holds fewer entries than `total` (the server capped the page). */
    capped: boolean;
    /** Built from the server's pending page (false = the page has not arrived; the 200-row window stood in). */
    fromPage: boolean;
}

const stamp = (iso: string | null | undefined): number => {
    const ms = Date.parse(iso ?? '');
    return Number.isFinite(ms) ? ms : 0;
};

const oldestFirst = (a: LedgerEntry, b: LedgerEntry): number =>
    stamp(a.createdAt) - stamp(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The desk's list: the server's pending page (every pending entry, oldest first, capped with an
 * exact total), kept live by the ledger slice that realtime patches row by row. A row the slice
 * holds in a newer state replaces its page copy (so one approved elsewhere leaves the desk), and a
 * pending row the page lacks is shown too (one submitted since the page loaded). While the page is
 * capped such a row may already be inside `total`, so it is not added to the count; the next full
 * load makes the count exact again.
 */
export function buildDeskView(page: LedgerEntryPage | null, live: readonly LedgerEntry[]): DeskView {
    const liveById = new Map<string, LedgerEntry>();
    for (const e of live) liveById.set(e.id, e);

    const shown = new Map<string, LedgerEntry>();
    const pageIds = new Set<string>();
    let resolved = 0;
    for (const e of page?.entries ?? []) {
        pageIds.add(e.id);
        const fresh = liveById.get(e.id);
        const current = fresh && stamp(fresh.updatedAt) >= stamp(e.updatedAt) ? fresh : e;
        if (current.status === 'pending') shown.set(current.id, current);
        else resolved += 1;
    }

    const pageCapped = page ? page.total > page.entries.length : false;
    let added = 0;
    for (const e of live) {
        if (e.status !== 'pending' || pageIds.has(e.id) || shown.has(e.id)) continue;
        shown.set(e.id, e);
        added += 1;
    }

    const entries = [...shown.values()].sort(oldestFirst);
    const counted = page ? page.total - resolved + (pageCapped ? 0 : added) : entries.length;
    const total = Math.max(counted, entries.length);
    return { entries, total, capped: total > entries.length, fromPage: page !== null };
}

/**
 * The Requests tab's badge: the desk's own count, so the badge and the desk agree and a pending
 * payout counts like any other entry. Before the page arrives, the overview's pending figures.
 */
export function requestsBadgeCount(desk: DeskView, overview: FinancesOverview | null): number {
    if (desk.fromPage || !overview) return desk.total;
    return overview.pendingDepositsCount + overview.pendingWithdrawalsCount;
}

// ---------------------------------------------------------------------------
// How the ledger register reads; a row's title, a reversal shown as one act with two rows, a settlement batch and a
// transfer folded. Pure; the `finance_ledger` page feeds them (lib/db/financePosition.ts).
// ---------------------------------------------------------------------------

/** The entry types in a member's words. */
export const LEDGER_ENTRY_TYPE_WORDS: Readonly<Record<LedgerEntry['entryType'], string>> = {
    deposit: 'Deposit',
    withdrawal: 'Withdrawal',
    transfer: 'Transfer',
    payout: 'Payout',
    adjustment: 'Adjustment',
};

/** The first line of a free-text field, trimmed; null when there is none. */
function firstLine(text: string | null | undefined): string | null {
    if (typeof text !== 'string') return null;
    const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
    return line ?? null;
}

/**
 * A row's WHAT line (1e): a restricted operation reads as one; otherwise the entry's own words (the claim's note, the
 * request's or the adjustment's reason — the first line, the desk's later reason lines aside), else what produced it,
 * else its reference, else its type. Never the payee: that is the WHO column's.
 */
export function ledgerEntryTitle(
    entry: Pick<LedgerEntry, 'entryType' | 'notes' | 'memo' | 'source' | 'operationUuid' | 'operationWithheld'>,
    ctx: LedgerSourceContext = {},
): string {
    if (entry.operationWithheld === true) return LEDGER_SOURCE_WITHHELD_OPERATION;
    const note = firstLine(entry.notes);
    if (note && !/^\[(?:rejected|withdrawn|reversal)\]/.test(note)) return note;
    const source = describeLedgerSource(entry, ctx);
    if (source) return source;
    if (entry.memo && entry.memo.trim()) return entry.memo.trim();
    return LEDGER_ENTRY_TYPE_WORDS[entry.entryType] ?? 'Entry';
}

/** One line of the register: an entry alone, a reversal (one act, two rows), a settlement batch or a transfer's legs. */
export type LedgerRegisterItem =
    | { kind: 'entry'; entry: LedgerEntry }
    | { kind: 'reversal'; original: LedgerEntry | null; correction: LedgerEntry }
    | { kind: 'batch'; groupId: string; entries: LedgerEntry[] }
    | { kind: 'transfer'; groupId: string; legs: LedgerEntry[] };

/** A correction is an adjustment that names the entry it reverses. */
const isCorrection = (e: LedgerEntry): boolean => e.entryType === 'adjustment' && typeof e.relatedEntryId === 'string' && e.relatedEntryId !== '';

/**
 * The page as the register shows it, in the page's order. A reversal is ONE item at the place the first of its two rows
 * appears, its other half taken from the page or from `partners` (the rows the server sent because the page cut the
 * pair); an original whose correction the server could not send stays an entry, never a pair with a hole. Consecutive
 * rows of one group fold: a transfer's legs, and a settlement's batch (two or more rows with source `operation`). A row
 * the server withheld carries no group id, so it never folds into a batch it may not see.
 */
export function buildLedgerRegister(entries: readonly LedgerEntry[], partners: readonly LedgerEntry[] = []): LedgerRegisterItem[] {
    const byId = new Map<string, LedgerEntry>();
    for (const e of [...partners, ...entries]) byId.set(e.id, e);
    const correctionOf = new Map<string, LedgerEntry>();
    for (const e of byId.values()) if (isCorrection(e)) correctionOf.set(e.relatedEntryId as string, e);

    const used = new Set<string>();
    const items: LedgerRegisterItem[] = [];
    for (const e of entries) {
        if (used.has(e.id)) continue;
        if (isCorrection(e)) {
            const original = byId.get(e.relatedEntryId as string) ?? null;
            used.add(e.id);
            if (original) used.add(original.id);
            items.push({ kind: 'reversal', original, correction: e });
            continue;
        }
        const correction = e.status === 'reversed' ? correctionOf.get(e.id) : undefined;
        if (correction) {
            used.add(e.id);
            used.add(correction.id);
            items.push({ kind: 'reversal', original: e, correction });
            continue;
        }
        used.add(e.id);
        const last = items[items.length - 1];
        const group = e.transferGroupId;
        if (group && last) {
            if (e.entryType === 'transfer' && last.kind === 'transfer' && last.groupId === group) { last.legs.push(e); continue; }
            if (e.source === 'operation' && last.kind === 'batch' && last.groupId === group) { last.entries.push(e); continue; }
            if (last.kind === 'entry' && last.entry.transferGroupId === group) {
                if (e.entryType === 'transfer' && last.entry.entryType === 'transfer') {
                    items[items.length - 1] = { kind: 'transfer', groupId: group, legs: [last.entry, e] };
                    continue;
                }
                if (e.source === 'operation' && last.entry.source === 'operation') {
                    items[items.length - 1] = { kind: 'batch', groupId: group, entries: [last.entry, e] };
                    continue;
                }
            }
        }
        items.push({ kind: 'entry', entry: e });
    }
    return items;
}

/** The Money section's words (1j), in the member's own voice. */
export const MONEY_PANEL_WORDS = Object.freeze({
    owedToMe: 'The org owes me',
    paidIn: "I've paid in",
    waiting: 'Waiting on an officer',
    entries: 'Every entry with my name on it',
    owedNote: 'Owed means an officer still has to send it to you in game.',
});

/**
 * The visibility line under the Money section: it follows the preset and never claims a privacy open books does not
 * give. Unknown (the preset could not be read) says nothing rather than guess. Only finance:view holders read the ledger
 * (the Member set under open books, plus any other set holding it, officers or not), so neither line names "every
 * member" or "the officers" alone. Summary only is the second line: its members read totals, never these entries.
 */
export function moneyVisibilityLine(ledgerOpenToMembers: boolean | null): string | null {
    if (ledgerOpenToMembers === null) return null;
    return ledgerOpenToMembers
        ? 'Open books: members who read the ledger see these entries.'
        : 'Only you and those who read the ledger see these entries.';
}
