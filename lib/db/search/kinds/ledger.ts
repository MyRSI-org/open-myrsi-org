// The ledger's own search (finance_ledger; finance:view, the Finances switch, the Client role id), spending the ledger
// search's own limit (a refusal is a kind that did not answer). The longest word is the ledger search's text, planned for
// this viewer (lib/db/ledgerSearch.ts: a row withheld from them, an operation they may not see, never matches on any word, in
// SQL before the cut); the rows are read in two phases and redacted on the plan's one decision, exactly as the Ledger page
// withholds a memo. A line is kept when every word is in what its row shows (its title, its reference, its note, its payee by
// the name the app shows and their callsign: the names the ledger search matches a member by). A partial plan, or a cut that
// came before every word was checked, reads RECENT RECORDS ONLY, never a complete search; a further match is claimed only
// when one was proved on the row. Read only: nothing here writes money. Opens the line on the Ledger.

import { readLedgerRowsById, searchLedgerRows, type LedgerPayee } from '../../financePosition.js';
import { ledgerSearchLimiter } from '../../../authRateLimit.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import { longestWord } from './subject.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { LedgerEntry } from '../../../../types.js';

/** The words an entry type is called on the Ledger. */
const ENTRY_WORDS: Readonly<Record<string, string>> = Object.freeze({
    deposit: 'Deposit', withdrawal: 'Withdrawal', transfer: 'Transfer', payout: 'Payout', adjustment: 'Correction',
});

/** The words a line's state is called on the Ledger. */
const STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
    pending: 'Pending', confirmed: 'Confirmed', rejected: 'Rejected', reversed: 'Reversed', receivable: 'Receivable', collected: 'Collected',
});

/** The row's title: the first line of its note (the memo in the reader's words), else its reference, else its type. */
const titleOf = (e: LedgerEntry): string => {
    const first = (e.notes ?? '').split('\n')[0]?.trim() ?? '';
    return first !== '' ? first : e.memo && e.memo.trim() !== '' ? e.memo.trim() : ENTRY_WORDS[e.entryType] ?? 'Ledger line';
};

type Payees = ReadonlyMap<number, LedgerPayee>;

/** The member a line names (one the redaction left on it), as the app shows them. */
const memberOf = (e: LedgerEntry, payees: Payees): LedgerPayee | undefined =>
    (e.counterparty && e.counterpartyUserId !== null ? payees.get(e.counterpartyUserId) : undefined);

/** Who the line names: a member by the name the app shows (the embed's name when it could not be read), or a payee typed as text. */
const payeeOf = (e: LedgerEntry, payees: Payees): string => memberOf(e, payees)?.name ?? e.counterparty?.name ?? e.counterpartyText ?? '';

/** The named member's callsign: the ledger search finds a line by it, so the row shows it. */
const callsignOf = (e: LedgerEntry, payees: Payees): string => memberOf(e, payees)?.callsign ?? '';

const ledgerRecordOf = (e: LedgerEntry, payees: Payees): SearchRecord => ({
    kind: 'ledger',
    id: e.id,
    title: titleOf(e),
    sub: [ENTRY_WORDS[e.entryType] ?? '', payeeOf(e, payees), callsignOf(e, payees)].filter((s) => s !== '').join(' · '),
    link: `?view=finances&page=ledger&entry=${e.id}`,
    mono: e.memo && e.memo.trim() !== '' ? e.memo.trim() : undefined,
});

export const ledgerAdapter: SearchAdapter = {
    kind: 'ledger',
    mirrors: { subset: 'finance_ledger' },
    dated: true,
    involves: false,
    // The plan's reads (the members named, the operations the ledger names, their visibility), the ids, the rows, the
    // redaction: one after another.
    statements: 1,
    matches: ['memo', 'notes', 'counterparty_text', 'counterparty_user_id'],
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        if (since !== null || before !== null || involves !== null) throw new Error('ledger: `since:`, `before:` and `@` arrive with T3');
        // The ledger search's own limit, per member (the Ledger's search spends the same bucket).
        if (!ledgerSearchLimiter.check(`${organizationId}:${viewer.id}`).ok) throw new Error('ledger: the ledger search limit');
        const found = await searchLedgerRows(organizationId, viewer, { text: longestWord(words), take: cap + 1 });
        const rows: SearchHit[] = [];
        for (const e of found.entries) {
            const hit = hitOf(words, {
                exact: [e.memo ?? ''],
                names: [titleOf(e), payeeOf(e, found.payees), callsignOf(e, found.payees), e.counterparty?.rsiHandle ?? ''],
                body: [e.memo ?? '', e.notes ?? '', e.counterpartyText ?? ''],
            }, {
                ...ledgerRecordOf(e, found.payees),
                at: e.createdAt ?? null,
                mine: isRecentlyMine(e.counterpartyUserId === viewer.id || e.createdByUserId === viewer.id, e.updatedAt, nowMs),
                status: e.withdrawnByMember ? 'Withdrawn' : STATUS_WORDS[e.status],
                snippet: snippetOf((e.notes ?? '').split('\n').slice(1).join(' ')),
            });
            if (hit) rows.push(hit);
        }
        // A cut proves a further match only when a row past the cap was itself checked and kept.
        const proved = rows.length > cap;
        const cutBeforeCheck = found.cut && !proved;
        return { rows, more: proved, state: found.partial || cutBeforeCheck ? 'recent' : 'server' };
    },
    // The line as the Ledger shows it to this viewer, by id (a withheld one with its memo removed).
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            const read = await readLedgerRowsById(organizationId, viewer, ids);
            return read.entries.map((e) => ledgerRecordOf(e, read.payees));
        },
    },
};
