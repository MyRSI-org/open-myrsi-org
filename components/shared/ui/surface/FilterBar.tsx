import React, { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { TextInput } from './Field';
import CountedFilter, { type CountedFilterClasses, type CountedFilterOption, type CountedFilterTone } from './CountedFilter';
import FacetMenu, { type FacetMenuProps } from './FacetMenu';
import ActiveChips from './ActiveChips';
import FilterSheet from './FilterSheet';
import Refreshing from './Refreshing';
import { CLEAR_ALL_CLASS, KIT_FOCUS, countWords, facetWord, grouped } from './filterKit';
import { cx } from './cx';

/**
 * The one filter bar. Every list that filters wears it, so a reader learns it once.
 *
 * Three kinds of control, three looks. A FILTER narrows the same rows: round pills, search first, a live "6 of 120".
 * A VIEW control lays the same rows out another way (group by, list or units, order): the `view` slot at the bar's
 * right, square-cornered, no counts. NAVIGATION (other columns, other actions) is a PageBar link or a TabStrip tab,
 * never this bar.
 *
 * From md: line one is the search (top-left, 34px), each facet as a FacetMenu pill, and Clear all once anything is
 * set; line two is the optional quick row (the one status-like facet, six values or fewer, as counted pills that WRAP)
 * then the count and the view control at the right. With no quick row the count and view close line one.
 * Under md: the search and a Filters button (its badge counts the facets set inside it), the quick row, the set
 * facets as removable chips with Clear all, then the count and the view control. Every control is 44px there, and
 * nothing scrolls sideways at any width: the bar has no overflow box at all. The list's order rides the count at every
 * width (it wraps on a phone); a list whose Pager says the whole (`narrowedOnly`) counts here only while narrowed.
 *
 * One DOM for both widths (the search is never mounted twice, so typing survives a rotation); only Clear all is drawn
 * twice, one per width, and CSS shows one.
 */
export type BarFacet = FacetMenuProps<string | number> & {
    /** Handed back by the chips; unique in the bar. */
    key: string;
};

export interface BarQuick {
    /** Names the group ("Filter by duty"). */
    label: string;
    options: readonly CountedFilterOption[];
    value: string;
    onChange: (key: string) => void;
    /** The value the list opens on; any other value counts as set (Clear all returns it here). */
    defaultValue: string;
    tone?: CountedFilterTone | ((key: string) => CountedFilterTone);
    optionClasses?: (key: string) => CountedFilterClasses;
    /**
     * Under md, the quick row as ONE menu pill with this name ("Show All 105") instead of pills that wrap, for a quick row
     * of many values that would stand two or three 44px rows tall on a phone. The same choices and counts; from md the
     * counted pills as ever.
     */
    phoneMenu?: string;
}

export interface BarSearch {
    value: string;
    onChange: (value: string) => void;
    /** What it searches, as a reader would say it: "Name, handle or rank". Also its name unless `label` is given. */
    placeholder: string;
    label?: string;
    /** The most characters it takes (the browser stops typing there), where the server has a bound (the Ledger's 80). */
    maxLength?: number;
    /** The value is refused (the caller says why in the element `describedBy` names): the field wears the risk ring. */
    invalid?: boolean;
    /** The id of the element that says why the value is refused. */
    describedBy?: string;
}

export interface BarCount {
    /** Rows the filters leave; null when it could not be read (no count is drawn, never a 0). */
    shown: number | null;
    /** Rows before filtering, when known. */
    total?: number | null;
    /** Plural noun: "members". */
    noun: string;
    nounOne?: string;
    /** The order the rows are in ("available first"), drawn at every width (it wraps under md, never scrolls). */
    order?: string;
    /**
     * The list's Pager says the whole ("Page 1 of 5 · 120 members"), so the bar draws its count only while the filters
     * narrow the list ("20 of 120"); otherwise the order alone. The sheet's "Show N" still reads `shown`.
     */
    narrowedOnly?: boolean;
}

export interface FilterBarProps {
    /** The bar's name for assistive tech and the sheet's title: "Filter personnel". */
    label: string;
    search?: BarSearch;
    facets?: readonly BarFacet[];
    quick?: BarQuick;
    count?: BarCount;
    /** The view control (a Segmented, a Group by menu). Square, never a pill; its segments stand 44px under md. */
    view?: ReactNode;
    /** The view control's caption, drawn from md before it ("Arrange"); the control keeps its own accessible name. */
    viewLabel?: string;
    /**
     * With a quick row, the count and the view control close line one (the search's line) from md, as they do on a bar
     * with no quick row, and the quick row has line two to itself: a bar whose quick row is long and wraps (the
     * Operations centre's lanes) stands no taller for its view switch and its count. Under md the view closes line one
     * and the count the quick row (beside its menu). Without a quick row the bar is as ever.
     */
    viewBesideSearch?: boolean;
    /** Clears every filter (search, facets, quick row). Clear all is drawn only while something is set. */
    onClearAll?: () => void;
    /** The list is drawing its last answer while it is read again: the count's line says so. */
    refreshing?: boolean;
    className?: string;
}

/** The quick row as one menu pill on a phone (`BarQuick.phoneMenu`): the default value is its unset choice. */
function QuickMenu({ quick, name }: { quick: BarQuick; name: string }) {
    const all = quick.options.find((o) => o.key === quick.defaultValue);
    const rest = quick.options.filter((o) => o.key !== quick.defaultValue).map((o) => ({ value: o.key, label: o.label, count: o.count, more: o.more }));
    return (
        <div className="md:hidden" data-quick-menu="">
            <FacetMenu
                name={name}
                value={quick.value === quick.defaultValue ? null : quick.value}
                options={rest}
                onChange={(v) => quick.onChange(v ?? quick.defaultValue)}
                anyLabel={all?.label ?? 'All'}
                anyCount={all?.count ?? null}
            />
        </div>
    );
}

/**
 * The search a reader was typing in when its bar left the page with the focus still in it while the page was drawing its last
 * answer (`refreshing`): that page goes to loading when the answer is forgotten, and its bar goes with it. The same bar on the
 * same page (its label and the address it was drawn at), back, takes the focus and the caret again, unless the focus went
 * anywhere since. A bar that leaves any other way (the reader left the page) takes nothing.
 */
let typing: { label: string; place: string; start: number | null; end: number | null } | null = null;
/** The page a bar is drawn on: the app's path and the view its address names (never the filters it may carry). */
const placeNow = (): string => (typeof window === 'undefined' ? '' : `${window.location.pathname}?${new URLSearchParams(window.location.search).get('view') ?? ''}`);
const forgetTyping = () => { typing = null; };
// A focus anywhere forgets it (a focus put back on the search forgets it too, after it was taken). The listener goes on with
// the first bar drawn, never at import: the kit's barrel is marked free of side effects.
let forgetsOnFocus = false;
const listenForFocus = () => {
    if (forgetsOnFocus || typeof document === 'undefined') return;
    document.addEventListener('focusin', forgetTyping);
    forgetsOnFocus = true;
};

/** Drawn at this width (not inside a display:none box). Without checkVisibility (an older engine) it counts as drawn. */
const displayed = (el: HTMLElement | null): el is HTMLElement => el !== null && (typeof el.checkVisibility !== 'function' || el.checkVisibility());

export default function FilterBar({ label, search, facets = [], quick, count, view, viewLabel, viewBesideSearch = false, onClearAll, refreshing = false, className = '' }: FilterBarProps) {
    const [sheet, setSheet] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const filtersRef = useRef<HTMLButtonElement>(null);
    const facetsRef = useRef<HTMLDivElement>(null);
    const searched = search !== undefined;
    // As the bar was last drawn: whether its page was drawing its last answer (only then is the search kept for its return), and
    // where. Taken at each draw: a browser Back has moved the address before the bar leaves.
    const drawnRef = useRef({ refreshing, place: '' });
    useLayoutEffect(() => { drawnRef.current = { refreshing, place: placeNow() }; });
    // Before the bar leaves the DOM (a layout effect's cleanup), so the focus is still in its search.
    useLayoutEffect(() => {
        listenForFocus();
        const input = searchRef.current;
        // Any bar that comes takes the word: another bar means another page, and it is not handed on.
        const left = typing;
        forgetTyping();
        const at = document.activeElement;
        if (input && left !== null && left.label === label && left.place === placeNow() && (at === null || at === document.body)) {
            input.focus();
            try { input.setSelectionRange(left.start, left.end); } catch { /* a field without a caret */ }
        }
        return () => {
            if (!input || input !== document.activeElement || !drawnRef.current.refreshing) return;
            typing = { label, place: drawnRef.current.place, start: input.selectionStart, end: input.selectionEnd };
        };
    }, [label, searched]);
    // The facets a reader has set: the Filters button's badge and the phone's chips.
    const set = facets.filter((f) => f.value !== (f.defaultValue ?? null));
    const anySet = set.length > 0 || (search?.value.trim() ?? '') !== '' || (quick !== undefined && quick.value !== quick.defaultValue);
    const narrowed = count !== undefined && count.shown !== null && count.total !== null && count.total !== undefined && count.shown !== count.total;
    const words = count && (narrowed || !count.narrowedOnly) ? countWords(count.shown, count.total, count.noun, count.nounOne) : null;
    const order = count?.order || null;

    // Clear all takes away the control that was pressed; the focus goes to the search, else the Filters button (a
    // phone), else the first facet's menu (from md, where the Filters button is not drawn): where a reader starts again.
    const canClear = onClearAll !== undefined && anySet;
    const restart = () => {
        if (searchRef.current) { searchRef.current.focus(); return; }
        if (facetsRef.current && !displayed(filtersRef.current)) {
            const first = facetsRef.current.querySelector<HTMLElement>('button[aria-haspopup]');
            if (displayed(first)) { first.focus(); return; }
        }
        filtersRef.current?.focus();
    };
    const clearAll = () => {
        onClearAll?.();
        restart();
    };

    // The count and the view on the search's line (`viewBesideSearch`), only where a quick row would otherwise push
    // them down. From md the flex order puts line one's items first (0), then the count (1) and the view (2), then the
    // line break and the quick row (3); under md the DOM order stands (the view after the search, the count last).
    const viewUp = viewBesideSearch && view !== undefined && view !== null && quick !== undefined;
    const viewSlot = (withRule: boolean) => (
        // A hairline sets the view control apart from the count and the order: Arrange is no word of that sentence.
        <div data-filter-view="" className={cx('flex shrink-0 items-center gap-2.5', withRule && 'md:border-l md:border-line-2 md:pl-3', viewUp && 'max-md:ml-auto md:order-2')}>
            {viewLabel && <span aria-hidden="true" className="max-md:hidden font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">{viewLabel}</span>}
            {view}
        </div>
    );

    const counted = words !== null || order !== null;
    const countLine = (counted || refreshing) && (
        <p aria-live="polite" aria-atomic="true" data-filter-count="" className="min-w-0 font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint tabular-nums md:whitespace-nowrap">
            {words !== null && <span key={words} className={cx('sf-count-tick', narrowed ? 'text-ink-2' : 'text-mute')}>{words}</span>}
            {order !== null && <span>{words !== null ? ` · ${order}` : order}</span>}
            {refreshing && <>{counted ? ' · ' : null}<Refreshing /></>}
        </p>
    );

    return (
        <div role="search" aria-label={label} data-filter-bar="" className={cx('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2.5', className)}>
            {search && (
                <KitSearch
                    inputRef={searchRef}
                    value={search.value}
                    onChange={search.onChange}
                    placeholder={search.placeholder}
                    label={search.label}
                    maxLength={search.maxLength}
                    aria-invalid={search.invalid ? true : undefined}
                    aria-describedby={search.invalid ? search.describedBy : undefined}
                    className="flex-1 md:flex-none md:w-64"
                />
            )}
            {facets.length > 0 && (
                <button
                    ref={filtersRef}
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={set.length > 0 ? `Filters ${set.length} set` : undefined}
                    onClick={() => setSheet(true)}
                    className={cx(
                        'md:hidden inline-flex shrink-0 items-center gap-2 rounded-full border px-4 min-h-11 font-mono text-[10.5px] font-bold uppercase tracking-[0.12em] transition-colors duration-150 active:scale-[0.98]',
                        set.length > 0 ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-panel text-ink-2 hover:border-line-strong',
                        KIT_FOCUS,
                        !search && 'mr-auto',
                    )}
                >
                    <i className="fa-solid fa-sliders text-[11px]" aria-hidden="true" />
                    Filters
                    {set.length > 0 && (
                        <>
                            {' '}
                            <span className="sf-count-tick inline-flex min-w-[18px] items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-[9.5px] text-on-accent">{grouped(set.length)}</span>
                        </>
                    )}
                </button>
            )}
            {facets.length > 0 && (
                <div ref={facetsRef} className="hidden md:contents" data-filter-facets="">
                    {facets.map(({ key, ...f }) => <FacetMenu key={key} {...f} />)}
                </div>
            )}
            {canClear && <button type="button" onClick={clearAll} className={cx(CLEAR_ALL_CLASS, 'max-md:hidden')}>Clear all</button>}
            {viewUp && viewSlot(!!countLine)}
            {quick && (
                <>
                    {/* A line break inside the one flex row: the quick row starts line two. */}
                    <div aria-hidden="true" className={cx('basis-full h-0', viewUp && 'md:order-3')} />
                    <CountedFilter
                        label={quick.label}
                        options={quick.options}
                        value={quick.value}
                        onChange={quick.onChange}
                        tone={quick.tone}
                        optionClasses={quick.optionClasses}
                        size="bar"
                        className={cx('min-w-0 max-md:basis-full', quick.phoneMenu !== undefined && 'max-md:hidden', viewUp && 'md:order-3')}
                    />
                    {quick.phoneMenu !== undefined && <QuickMenu quick={quick} name={quick.phoneMenu} />}
                </>
            )}
            {set.length > 0 && (
                <ActiveChips
                    className="md:hidden basis-full"
                    chips={set.map((f) => ({ key: f.key, name: f.name, value: facetWord(f.options, f.value, f.anyLabel) }))}
                    onRemove={(k) => { const f = facets.find((x) => x.key === k); f?.onChange(f.defaultValue ?? null); }}
                    fallbackRef={filtersRef}
                    onClearAll={canClear ? clearAll : undefined}
                />
            )}
            {set.length === 0 && canClear && (
                <button type="button" onClick={clearAll} className={cx(CLEAR_ALL_CLASS, 'md:hidden')}>Clear all</button>
            )}
            {viewUp ? countLine && (
                // From md the count closes line one before the view; under md it closes the quick row (beside its menu).
                <div className="ml-auto flex min-w-0 items-center gap-3 md:order-1">{countLine}</div>
            ) : (countLine || view) && (
                <div className="ml-auto flex min-w-0 items-center gap-3 max-md:basis-full max-md:justify-between">
                    {countLine || <span />}
                    {view && viewSlot(!!countLine)}
                </div>
            )}
            {facets.length > 0 && (
                <FilterSheet
                    open={sheet}
                    onClose={() => setSheet(false)}
                    title={label}
                    facets={facets}
                    shown={count?.shown ?? null}
                    noun={count?.noun ?? 'results'}
                    nounOne={count?.nounOne}
                    onClearAll={onClearAll}
                    anySet={anySet}
                />
            )}
        </div>
    );
}

/**
 * The bar's search field on its own (the glyph, the placeholder saying what it searches, the browser's clear), for a
 * list searched outside a bar: a picker in a dialog (Logistics' Ask for kit, Withdraw commodities). One field, so a
 * reader meets the same search everywhere.
 */
export function KitSearch({ inputRef, value, onChange, placeholder, label, className = '', ...rest }: {
    inputRef?: React.Ref<HTMLInputElement>;
    value: string;
    onChange: (value: string) => void;
    /** What it searches, as a reader would say it. Also its name unless `label` is given. */
    placeholder: string;
    label?: string;
    className?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'placeholder' | 'className'>) {
    return (
        <div className={cx('relative min-w-0', className)}>
            <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-faint" aria-hidden="true" />
            <TextInput
                ref={inputRef}
                type="search"
                aria-label={label ?? placeholder}
                placeholder={placeholder}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="pl-9 py-[7px] min-h-[34px] max-md:min-h-11 text-[12.5px]"
                {...rest}
            />
        </div>
    );
}
