/// <reference types="vite/client" />
// Types `import.meta.env` for the DEV-only option-count guard below; nothing else here
// reads Vite env.
import React, { ReactNode, useCallback, useRef } from 'react';
import { cx } from './cx';

export interface SegOption {
    value: string;
    label: string;
    /** Leading glyph, decorative — the label carries the meaning. */
    icon?: ReactNode;
}

export type SegmentedSize = 'sm' | 'md';

/**
 * Two or three options, enforced at compile time. Four or more is a select; counts
 * belong on filter pills (`CountedFilter`), never here.
 */
export type SegmentedOptions =
    | readonly [SegOption, SegOption]
    | readonly [SegOption, SegOption, SegOption];

interface SegmentedProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    options: SegmentedOptions;
    /** `value` of the checked option. */
    value: string;
    onChange: (value: string) => void;
    /** The group's accessible name ("Queue view"), read before the checked option. */
    label: string;
    size?: SegmentedSize;
    className?: string;
}

const MAX_OPTIONS = 3;

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const RAIL = 'inline-flex items-center bg-well border border-line rounded-lg p-[3px]';
const SEGMENT_BASE = 'inline-flex items-center justify-center gap-1.5 leading-none whitespace-nowrap select-none font-semibold rounded-md border transition-[background-color,color] duration-150';
// The unchecked segment keeps a transparent border so the checked one's real border
// does not shift its neighbours by a pixel when the choice moves.
// The checked segment lifts by fill and border alone; the Baseline draws no shadow here.
const SEGMENT_CHECKED = 'bg-panel text-ink border-line-strong';
const SEGMENT_UNCHECKED = 'bg-transparent text-mute hover:text-ink border-transparent';

const SIZE: Record<SegmentedSize, string> = {
    // 12px is the prose floor; a control label is read as a word, not a microlabel. Under md a segment stands 44px,
    // the touch floor.
    sm: 'text-[12px] px-2.5 py-[5px] max-md:min-h-11',
    md: 'text-[12px] px-3 py-[7px] max-md:min-h-11',
};

/**
 * The tuple type stops a fourth option at compile time; this stops one at runtime (a
 * JS caller, a cast, a list built from data). Dev throws so the mistake is seen; prod
 * clamps so a live screen never blanks over a filter count.
 */
function boundOptions(options: readonly SegOption[]): readonly SegOption[] {
    if (options.length <= MAX_OPTIONS) return options;
    if (import.meta.env.DEV) {
        throw new Error(`Segmented takes 2 or 3 options, got ${options.length}. Four or more is a select; counts belong on filter pills.`);
    }
    return options.slice(0, MAX_OPTIONS);
}

/**
 * Two or three mutually exclusive views ("Yours · Unclaimed · All"). Shows no counts.
 *
 * Semantics are a radio group, not tabs: `role="radiogroup"` named by `label`, each
 * segment a `<button type="button" role="radio" aria-checked>`. Roving tabindex — only
 * the checked segment is in the tab order; ArrowLeft / ArrowRight (and Up / Down, as
 * native radios do) move focus AND selection with wrap, Home / End jump to the ends,
 * Space / Enter select the focused segment. Every pointer path has a keyboard twin.
 */
export default function Segmented({
    options,
    value,
    onChange,
    label,
    size = 'md',
    className = '',
    ...rest
}: SegmentedProps) {
    const items = boundOptions(options);
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);

    // Select by index, wrapping at the ends, and move focus with the selection so the
    // next arrow press continues from where the choice now is (the native radio contract).
    const selectAt = useCallback((index: number) => {
        const n = items.length;
        if (n === 0) return;
        const i = ((index % n) + n) % n;
        const item = items[i];
        if (!item) return;
        onChange(item.value);
        buttonsRef.current[i]?.focus();
    }, [items, onChange]);

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
        switch (e.key) {
            case 'ArrowRight':
            case 'ArrowDown':
                e.preventDefault();
                selectAt(index + 1);
                break;
            case 'ArrowLeft':
            case 'ArrowUp':
                e.preventDefault();
                selectAt(index - 1);
                break;
            case 'Home':
                e.preventDefault();
                selectAt(0);
                break;
            case 'End':
                e.preventDefault();
                selectAt(items.length - 1);
                break;
            case ' ':
            case 'Enter':
                // Handled here rather than left to the button's native activation so the
                // selection is one code path; preventDefault stops the synthetic click
                // that would otherwise call onChange a second time.
                e.preventDefault();
                selectAt(index);
                break;
            default:
                break;
        }
    }, [selectAt, items.length]);

    // Roving tabindex needs exactly one stop: if `value` matches no option (stale key)
    // the first segment takes it so the group stays reachable by keyboard.
    const hasChecked = items.some((item) => item.value === value);

    return (
        <div
            {...rest}
            role="radiogroup"
            aria-label={label}
            className={cx(RAIL, className)}
        >
            {items.map((item, index) => {
                const checked = item.value === value;
                return (
                    <button
                        key={item.value}
                        ref={(el) => { buttonsRef.current[index] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={checked || (!hasChecked && index === 0) ? 0 : -1}
                        className={cx(SEGMENT_BASE, SIZE[size], checked ? SEGMENT_CHECKED : SEGMENT_UNCHECKED, FOCUS)}
                        onClick={() => onChange(item.value)}
                        onKeyDown={(e) => onKeyDown(e, index)}
                    >
                        {item.icon != null && (
                            <span className="inline-flex items-center flex-none" aria-hidden="true">{item.icon}</span>
                        )}
                        <span>{item.label}</span>
                    </button>
                );
            })}
        </div>
    );
}
