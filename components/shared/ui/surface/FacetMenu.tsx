import React, { useRef, useState } from 'react';
import Popover from './Popover';
import { INPUT_CLASS } from './Field';
import { cx } from './cx';
import { FACET_FIND_AT, KIT_FOCUS as FOCUS, facetWord, grouped } from './filterKit';

/**
 * One filter facet as a menu pill (grown from the Finances ledger's `Menu`).
 *
 * The pill names itself and its value: "UNIT Any". It opens a Popover menu of `menuitemradio` choices, the unset choice
 * ("Any") first. A set facet turns accent and carries its own clear button, a separate button named "Clear <name>", so
 * one facet comes off without opening anything. Counts sit beside each choice when the caller knows them; a count it
 * could not read (`null` or absent) draws no number, never a 0. Past 12 choices the menu opens on a find field (units,
 * makers, members), and the menu's arrow keys still walk the choices.
 *
 * Filters are round (pill radius is for filters only); a view control beside them is square. Every control stands 44px
 * under md and 34px from md, the height of the bar's search.
 */
export interface FacetOption<V extends string | number = string> {
    value: V;
    label: string;
    /** Rows this choice leaves. null or absent: not known, so no number is drawn (never a 0 for "we could not tell"). */
    count?: number | null;
    /** The count is a floor (more proved to follow), drawn "20+", as the counted pills draw it. */
    more?: boolean;
}

export interface FacetMenuProps<V extends string | number = string> {
    /** The facet's name: the pill's KEY word ("Unit"), the menu's name and "Clear Unit". */
    name: string;
    /** Font Awesome fragment before the KEY word, e.g. "fa-sitemap". Decorative. */
    icon?: string;
    /** The chosen value; null is unset (the "Any" choice). */
    value: V | null;
    /** The choices a reader may take, without the unset one. A choice the reader may not take is left out. */
    options: readonly FacetOption<V>[];
    /** Method syntax on purpose: a bar holds facets of several value types side by side. */
    onChange(value: V | null): void;
    /** The unset choice's word: "Any" by default ("Anyone" for a person). */
    anyLabel?: string;
    /** Rows the unset choice leaves (the whole list); null or absent draws no number. */
    anyCount?: number | null;
    /**
     * The value the list opens on when it is not the unset one (the armoury opens on the place holding the most kit):
     * at it the pill rests and draws no clear, and its clear (and Clear all) comes back to it. Absent: the unset choice.
     */
    defaultValue?: V | null;
    className?: string;
}

const BOX = 'inline-flex items-stretch rounded-full border transition-[background-color,border-color,color] duration-150';
const BOX_REST = 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink';
const BOX_SET = 'border-accent-line bg-accent-soft text-accent';
const TRIGGER = 'inline-flex items-center gap-2 min-h-[34px] max-md:min-h-11 whitespace-nowrap active:scale-[0.98] transition-transform duration-150';
const KEY = 'font-mono text-[10px] font-bold uppercase tracking-[0.12em]';
const ITEM = 'w-full flex items-center gap-3 rounded-md px-2.5 min-h-8 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink aria-checked:text-ink aria-checked:font-semibold outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function Count({ n, more = false }: { n: number | null | undefined; more?: boolean }) {
    if (n === null || n === undefined) return null;
    return <span className="font-mono text-[10.5px] font-normal tabular-nums text-dim">{more ? `${grouped(n)}+` : grouped(n)}</span>;
}

export default function FacetMenu<V extends string | number = string>({
    name, icon, value, options, onChange, anyLabel = 'Any', anyCount, defaultValue = null, className = '',
}: FacetMenuProps<V>) {
    const [open, setOpen] = useState(false);
    const [find, setFind] = useState('');
    const boxRef = useRef<HTMLSpanElement>(null);
    const on = value !== defaultValue;
    const findable = options.length > FACET_FIND_AT;
    const lower = name.toLowerCase();
    const q = find.trim().toLowerCase();
    const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;

    const setMenu = (next: boolean) => {
        setOpen(next);
        if (!next) setFind('');
    };
    const pick = (v: V | null) => {
        onChange(v);
        setMenu(false);
    };
    const clear = () => {
        onChange(defaultValue);
        // The clear button leaves with the value; the facet's own trigger keeps the focus.
        boxRef.current?.querySelector<HTMLElement>('button[aria-haspopup]')?.focus();
    };

    const item = (key: string, label: string, v: V | null, count: number | null | undefined, more?: boolean) => (
        <button key={key} type="button" role="menuitemradio" aria-checked={v === value} className={ITEM} onClick={() => pick(v)}>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <Count n={count} more={more} />
            <i className={cx('fa-solid fa-check w-3 text-[10px] text-accent', v === value ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
        </button>
    );

    return (
        <span ref={boxRef} data-facet={lower} data-set={on || undefined} className={cx(BOX, on ? BOX_SET : BOX_REST, className)}>
            <Popover
                role="menu"
                label={name}
                open={open}
                onOpenChange={setMenu}
                className={cx('max-h-[340px] w-64 overflow-y-auto', findable && 'scroll-pt-14')}
                trigger={(p) => (
                    <button type="button" {...p} className={cx(TRIGGER, FOCUS, on ? 'rounded-l-full pl-3.5 pr-2' : 'rounded-full px-3.5')}>
                        {icon && <i className={cx('fa-solid text-[10px]', icon, on ? '' : 'text-faint')} aria-hidden="true" />}
                        {/* Set, the key word steps back from its value by the hush: .75 on dark; none on light, where the
                            fitted accent on its wash has no headroom for it. */}
                        <span className={cx(KEY, on ? 'opacity-(--sf-hush)' : 'text-faint')}>{name}</span>
                        {' '}
                        <span className={cx('text-[12.5px]', on ? 'font-semibold' : 'text-ink-2')}>{facetWord(options, value, anyLabel)}</span>
                        <i className={cx('fa-solid fa-chevron-down text-[8px] transition-transform duration-150', open && 'rotate-180', on ? 'opacity-70' : 'opacity-60')} aria-hidden="true" />
                    </button>
                )}
            >
                {findable && (
                    <div className="sticky -top-2 z-10 -mx-2 -mt-2 bg-panel px-2.5 pt-2 pb-2">
                        <input
                            type="search"
                            aria-label={`Find a ${lower}`}
                            placeholder={`Find a ${lower}`}
                            value={find}
                            onChange={(e) => setFind(e.target.value)}
                            // Home and End move the caret here, not the menu's focus.
                            onKeyDown={(e) => { if (e.key === 'Home' || e.key === 'End') e.stopPropagation(); }}
                            className={cx(INPUT_CLASS, 'min-h-8 max-md:min-h-11 py-[6px] text-[12.5px]')}
                        />
                    </div>
                )}
                {item('__any', anyLabel, null, anyCount)}
                {shown.map((o) => item(String(o.value), o.label, o.value, o.count, o.more))}
                {findable && shown.length === 0 && (
                    <p className="px-2.5 py-2 text-[12.5px] text-mute">No {lower} matches that.</p>
                )}
                {findable && shown.length > 0 && (
                    // More below: pinned to the menu's foot while it scrolls; at the end it lies past the last choice.
                    <div aria-hidden="true" className="pointer-events-none sticky bottom-0 -mx-2 -mb-2 h-7 bg-linear-to-t from-panel to-transparent" />
                )}
            </Popover>
            {on && (
                <button
                    type="button"
                    aria-label={`Clear ${name}`}
                    onClick={clear}
                    className={cx('sf-facet-x inline-flex w-8 max-md:w-11 items-center justify-center rounded-r-full border-l border-accent-line hover:bg-accent-soft transition-colors duration-150', FOCUS)}
                >
                    <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                </button>
            )}
        </span>
    );
}
