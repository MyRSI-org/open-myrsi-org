import React, { useCallback, useRef } from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import { MonoLabel } from '../../../shared/ui';
import { PURPOSE_CARDS, PublicPagePurpose } from './publicPageForm';

/**
 * The front door has a purpose the org picks: client services · recruiting · both · presence only.
 * Four options is one past the kit's Segmented, and a Select would hide the choices, so it is a
 * radio group on the same contract the client home's ServicePicker uses: `role="radiogroup"` named
 * by `label`, each card a `<button type="button" role="radio" aria-checked>`, roving tabindex,
 * arrows move focus AND selection with wrap, Home / End jump, Space / Enter select.
 */

interface PurposePickerProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    value: PublicPagePurpose;
    onChange: (purpose: PublicPagePurpose) => void;
    /** The group's accessible name, read before the checked card. */
    label: string;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const CARD_BASE = 'text-left flex flex-col gap-2 rounded-xl border px-4 py-[15px] min-w-0 transition-[border-color,background-color] duration-150';
const CARD_CHECKED = 'border-accent-line bg-accent-soft';
const CARD_UNCHECKED = 'border-line bg-panel hover:border-line-strong';

export default function PurposePicker({ value, onChange, label, className = '', ...rest }: PurposePickerProps) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);

    const selectAt = useCallback((index: number) => {
        const n = PURPOSE_CARDS.length;
        const i = ((index % n) + n) % n;
        const card = PURPOSE_CARDS[i];
        if (!card) return;
        onChange(card.value);
        buttonsRef.current[i]?.focus();
    }, [onChange]);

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
                selectAt(PURPOSE_CARDS.length - 1);
                break;
            case ' ':
            case 'Enter':
                // One code path for the selection; preventDefault stops the synthetic click
                // that would otherwise call onChange a second time.
                e.preventDefault();
                selectAt(index);
                break;
            default:
                break;
        }
    }, [selectAt]);

    return (
        <div
            {...rest}
            role="radiogroup"
            aria-label={label}
            className={cx('grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3', className)}
        >
            {PURPOSE_CARDS.map((card, index) => {
                const checked = card.value === value;
                return (
                    <button
                        key={card.value}
                        ref={(el) => { buttonsRef.current[index] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={checked ? 0 : -1}
                        className={cx(CARD_BASE, checked ? CARD_CHECKED : CARD_UNCHECKED, FOCUS)}
                        onClick={() => onChange(card.value)}
                        onKeyDown={(e) => onKeyDown(e, index)}
                    >
                        <span className="flex items-center justify-between gap-2">
                            <MonoLabel size="md" tone={checked ? 'accent' : 'ink'}>{card.label}</MonoLabel>
                            {/* The tick is a second carrier beside the border: colour is never the only one. */}
                            <i aria-hidden="true" className={cx('fa-solid text-[12px]', checked ? 'fa-circle-check text-accent' : 'fa-circle text-trace')} />
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
