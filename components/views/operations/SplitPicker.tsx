import React, { useRef } from 'react';
import type { OperationPayoutMode } from '../../../types';
import { cx } from '../../shared/ui/surface/cx';

/**
 * How the take is split, the four models in the pass's order (Even · By time · By role weight · Custom), a radio row in
 * the kit Segmented's look. The kit Segmented holds two or three choices and the split is four, so this is its four-word
 * twin, as Academy's attendance marks are: `role="radiogroup"`, each model a radio, the arrow keys (and Home, End)
 * moving the choice with roving tabindex, a tap the choice. The debrief's Ledger & payout and the create wizard both
 * draw it, from one list of options (lib/operations/payoutModes.ts).
 */
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export interface SplitPick { value: OperationPayoutMode; label: string }

export default function SplitPicker({ options, value, onChange, label, busy, className }: {
    options: readonly SplitPick[];
    value: OperationPayoutMode;
    onChange: (mode: OperationPayoutMode) => void;
    /** The group's name ("Split model"). */
    label: string;
    busy?: boolean;
    className?: string;
}) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
    const at = options.findIndex((o) => o.value === value);
    const select = (index: number) => {
        const i = ((index % options.length) + options.length) % options.length;
        const next = options[i];
        if (!next) return;
        buttonsRef.current[i]?.focus();
        if (next.value !== value) onChange(next.value);
    };
    return (
        <div role="radiogroup" aria-label={label} aria-busy={busy ? 'true' : undefined}
            className={cx(
                // A phone has no room for the four side by side (By role weight is the long one): two by two there.
                'inline-flex max-w-full flex-wrap items-center rounded-lg border border-line bg-well p-[3px] max-[480px]:grid max-[480px]:w-full max-[480px]:grid-cols-2',
                busy && 'pointer-events-none opacity-60',
                className,
            )}>
            {options.map((o, i) => {
                const checked = o.value === value;
                return (
                    <button
                        key={o.value}
                        ref={(el) => { buttonsRef.current[i] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={checked || (at < 0 && i === 0) ? 0 : -1}
                        onClick={() => { if (!checked) onChange(o.value); }}
                        onKeyDown={(e) => {
                            const by: Record<string, number> = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: options.length - 1 };
                            if (e.key in by) { e.preventDefault(); select(by[e.key]); }
                        }}
                        className={cx(
                            'inline-flex items-center justify-center whitespace-nowrap rounded-md border px-3 py-[7px] text-[12px] font-semibold leading-none transition-[background-color,color] duration-150 max-md:min-h-11',
                            FOCUS,
                            checked ? 'border-line-strong bg-panel text-ink' : 'border-transparent bg-transparent text-mute hover:text-ink',
                        )}
                    >
                        {o.label}
                    </button>
                );
            })}
        </div>
    );
}
