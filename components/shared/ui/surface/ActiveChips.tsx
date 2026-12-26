import React, { useEffect, useRef } from 'react';
import { cx } from './cx';
import { CLEAR_ALL_CLASS, KIT_FOCUS as FOCUS } from './filterKit';

/**
 * What is narrowing the list, as removable chips. On a phone the facets live in the FilterSheet, so the bar shows
 * each set one here: "RANK Lieutenant x", one button that takes it off, and Clear all after them. Nothing set draws
 * nothing. When a chip goes, the focus moves to the chip that took its place (or Clear all, or the last chip); when
 * the last one goes, or Clear all, to fallbackRef (the bar's Filters button), never to the page's top.
 */
export interface ActiveChip {
    /** The facet's key, handed back to `onRemove`. */
    key: string;
    /** The facet's name ("Rank"). */
    name: string;
    /** The set value's word ("Lieutenant"). */
    value: string;
}

export interface ActiveChipsProps {
    chips: readonly ActiveChip[];
    onRemove: (key: string) => void;
    /** Clear every filter; drawn after the chips while any chip is shown. */
    onClearAll?: () => void;
    /** Takes the focus when no chip is left to hold it. */
    fallbackRef?: React.RefObject<HTMLElement | null>;
    className?: string;
}

export default function ActiveChips({ chips, onRemove, onClearAll, fallbackRef, className = '' }: ActiveChipsProps) {
    const boxRef = useRef<HTMLDivElement>(null);
    /** The index of the chip just removed, so focus lands on the one that took its place. */
    const removedRef = useRef<number | null>(null);

    useEffect(() => {
        const at = removedRef.current;
        if (at === null) return;
        removedRef.current = null;
        const buttons = boxRef.current ? Array.from(boxRef.current.querySelectorAll<HTMLElement>('button')) : [];
        buttons[Math.min(at, buttons.length - 1)]?.focus();
    }, [chips]);

    if (chips.length === 0) return null;
    return (
        <div ref={boxRef} role="group" aria-label="Filters set" className={cx('flex flex-wrap items-center gap-2', className)}>
            {chips.map((c, i) => (
                <button
                    key={c.key}
                    type="button"
                    aria-label={`Remove ${c.name} ${c.value}`}
                    onClick={() => {
                        removedRef.current = i;
                        onRemove(c.key);
                        // The last chip takes the group with it: hand the focus on before it goes.
                        if (chips.length === 1) fallbackRef?.current?.focus();
                    }}
                    className={cx('sf-enter inline-flex max-w-full items-center gap-2 rounded-full border border-accent-line bg-accent-soft pl-3.5 pr-3 min-h-[34px] max-md:min-h-11 text-accent hover:border-accent active:scale-[0.98]', FOCUS)}
                >
                    {/* The key word steps back from its value by the hush: .75 on dark; none on light (styles/surfaces.css). */}
                    <span className="font-mono text-[10px] font-bold uppercase tracking-[0.12em] opacity-(--sf-hush)">{c.name}</span>
                    <span className="min-w-0 truncate text-[12.5px] font-semibold">{c.value}</span>
                    <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                </button>
            ))}
            {onClearAll && (
                <button type="button" onClick={() => {
                    removedRef.current = chips.length;
                    onClearAll();
                    // Unless the caller already moved the focus on (the bar puts it in its search).
                    const at = document.activeElement;
                    if (!at || at === document.body || boxRef.current?.contains(at)) fallbackRef?.current?.focus();
                }} className={CLEAR_ALL_CLASS}>Clear all</button>
            )}
        </div>
    );
}
