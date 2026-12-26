import React from 'react';
import { cx } from '../../shared/ui/surface/cx';
import { SEARCH_SINCE_CHOICES, isSearchSinceChoice, searchSinceWords, withSearchSince, type SearchSinceChoice } from '../../../lib/search/parseQuery';

// =============================================================================
// The phone's date chip. Under md only; a desk types `since:`. The chip and a typed `since:` are one state, the term: picking
// a window writes `since:<words>` (withSearchSince), Any time takes it out, and a `since:` typed in other words shows as
// itself. A native select, so the phone's own picker opens; 44 px, as the type chips beside it.
// =============================================================================

const CHOICE_WORDS: Readonly<Record<SearchSinceChoice, string>> = {
    today: 'Today',
    'this week': 'This week',
    'this month': 'This month',
    'this year': 'This year',
};

const ANY = '';
const TYPED = 'typed';

export default function DateChip({ term, zone, onChange }: { term: string; zone?: string; onChange: (term: string) => void }) {
    const words = searchSinceWords(term, { zone });
    const value = words === null ? ANY : isSearchSinceChoice(words) ? words : TYPED;
    return (
        <span className="relative inline-flex shrink-0 md:hidden" data-testid="search-date-chip">
            <select
                aria-label="When"
                value={value}
                onChange={(e) => {
                    const v = e.target.value;
                    if (v === TYPED) return;
                    onChange(withSearchSince(term, isSearchSinceChoice(v) ? v : null, { zone }));
                }}
                className={cx(
                    'min-h-11 appearance-none rounded-full border py-[9px] pl-3 pr-8 font-mono text-[10px] font-bold uppercase leading-none tracking-[0.12em]',
                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                    value === ANY ? 'border-line bg-panel text-mute' : 'border-accent bg-accent text-on-accent',
                )}
            >
                <option value={ANY}>Any time</option>
                {value === TYPED && <option value={TYPED}>{`Since ${words ?? ''}`}</option>}
                {SEARCH_SINCE_CHOICES.map((c) => <option key={c} value={c}>{CHOICE_WORDS[c]}</option>)}
            </select>
            <i
                className={cx('fa-solid fa-chevron-down pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[9px]', value === ANY ? 'text-dim' : 'text-on-accent')}
                aria-hidden="true"
            />
        </span>
    );
}
