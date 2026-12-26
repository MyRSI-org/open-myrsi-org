import type { LedgerEntryType, TreasuryAccount } from '../../../../types';
import { LEDGER_CATEGORIES, LEDGER_CATEGORY_WORDS, LEDGER_ENTRY_TYPES, LEDGER_STATUSES, LEDGER_UNSORTED_WORD } from '../../../../lib/ledger';
import { LEDGER_ENTRY_TYPE_WORDS, LEDGER_STATUS_WORDS } from '../../../../lib/ledgerSourceLine';
import { monthWord, recentMonths, type LedgerFilter } from './ledgerQuery';

export interface FilterOption<V> { value: V; label: string }
type Option<V> = FilterOption<V>;

export interface FilterChoices {
    account: Option<string | null>[];
    type: Option<LedgerEntryType | null>[];
    status: Option<LedgerFilter['status']>[];
    month: Option<string | null>[];
    category: Option<LedgerFilter['category']>[];
    who: Option<LedgerFilter['who']>[];
}

const titleCase = (w: string) => w.charAt(0) + w.slice(1).toLowerCase();

export function filterChoices(accounts: readonly TreasuryAccount[], now: number, members: ReadonlyArray<{ id: number; name: string }>): FilterChoices {
    return {
        account: [{ value: null, label: 'All accounts' }, ...accounts.map((a) => ({ value: String(a.id), label: a.isActive ? a.name : `${a.name} (archived)` }))],
        type: [{ value: null, label: 'All types' }, ...LEDGER_ENTRY_TYPES.map((t) => ({ value: t, label: LEDGER_ENTRY_TYPE_WORDS[t] }))],
        status: [{ value: null, label: 'Any status' }, { value: 'booked', label: 'Booked' }, ...LEDGER_STATUSES.map((s) => ({ value: s, label: s === 'rejected' ? 'Rejected or withdrawn' : LEDGER_STATUS_WORDS[s] }))],
        month: [{ value: null, label: 'Any month' }, ...recentMonths(now).map((m) => ({ value: m, label: monthWord(m) }))],
        category: [{ value: null, label: 'Any category' }, ...LEDGER_CATEGORIES.map((c) => ({ value: c, label: titleCase(LEDGER_CATEGORY_WORDS[c]) })), { value: 'unsorted', label: titleCase(LEDGER_UNSORTED_WORD) }],
        who: [{ value: null, label: 'Anyone' }, { value: 'me', label: 'Me' }, ...members.map((m) => ({ value: m.id, label: m.name }))],
    };
}
