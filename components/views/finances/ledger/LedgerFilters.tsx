import React from 'react';
import { FilterBar, type BarCount, type BarFacet, type BarSearch } from '../../../shared/ui';
import { EMPTY_LEDGER_FILTER, monthWord, type LedgerFilter } from './ledgerQuery';
import type { FilterChoices, FilterOption as Option } from './filterChoices';

/**
 * 1e — the ledger's filters: account, type, status, month, category and who, each a menu of its choices. Every filter
 * runs on the server over every row. Who is "Anyone" or "Me" for a reader; an approver may also pick a member (the desk
 * reads anyone's entries; for everyone else the server refuses it, so it is not offered).
 *
 * The six facets are the kit FilterBar's round FacetMenu pills ("ACCOUNT General", a set one in the accent with its
 * own "Clear Account"), Clear all once anything is set, the order at the right (the footer Pager says how many), and
 * under md the kit's Filters button, chips and sheet. The server counts only the whole filtered view, so a choice
 * carries no count of its own (never a guessed one).
 *
 * The search leads the bar (the kit's search slot, first at every width): reference, memo or member, matched on the
 * server within what the reader may see. Clear all clears it with the facets.
 */
// The facets (the search has its own field, not a menu).
type Key = Exclude<keyof LedgerFilter, 'q'>;

const FACETS: ReadonlyArray<{ key: Key; name: string; icon?: string; anyLabel?: string }> = [
    { key: 'account', name: 'Account', icon: 'fa-vault' },
    { key: 'type', name: 'Type' },
    { key: 'status', name: 'Status' },
    { key: 'month', name: 'Month' },
    { key: 'category', name: 'Category', icon: 'fa-tag' },
    { key: 'who', name: 'Who', icon: 'fa-user', anyLabel: 'Anyone' },
];

export default function LedgerFilters({ filter, onChange, choices, count, search }: {
    filter: LedgerFilter;
    onChange: (next: LedgerFilter) => void;
    choices: FilterChoices;
    count?: BarCount;
    /** The search field (the page holds what is typed and when it is sent). */
    search?: BarSearch;
}) {
    const facets: BarFacet[] = FACETS.map((f) => {
        // The unset choice is the menu's own "Any" row; the rest are the facet's values.
        const opts = (choices[f.key] as Option<string | number | null>[]).filter((o): o is Option<string | number> => o.value !== null);
        // A month handed in from elsewhere (a seed) that the menu's recent months do not reach still reads as a month on
        // its pill ("March 2025"), never its raw key.
        const value = filter[f.key] as string | number | null;
        if (f.key === 'month' && typeof value === 'string' && !opts.some((o) => o.value === value)) opts.push({ value, label: monthWord(value) });
        return {
            key: f.key,
            name: f.name,
            icon: f.icon,
            anyLabel: f.anyLabel,
            value,
            options: opts.map((o) => ({ value: o.value, label: o.label })),
            onChange: (v: string | number | null) => onChange({ ...filter, [f.key]: v }),
        };
    });
    return (
        <FilterBar
            label="Filter the ledger"
            search={search}
            facets={facets}
            count={count}
            onClearAll={() => onChange(EMPTY_LEDGER_FILTER)}
            className="min-w-0 flex-1"
        />
    );
}
