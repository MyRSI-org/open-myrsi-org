import React, { useId, useState } from 'react';
import { cx } from './cx';
import { INPUT_CLASS } from './Field';

interface SliderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    /** Visible label; the range's accessible name through a real `<label for>`. */
    label: string;
    value: number;
    min: number;
    max: number;
    /** The grid the value snaps to, anchored at `min` like the native range. Defaults to 1. */
    step?: number;
    onChange(value: number): void;
    /** The text beside the value, e.g. "days". Also the tail of `aria-valuetext`. */
    unit?: string;
    /** Render a paired number input so the value can be typed when precision matters. */
    precise?: boolean;
    /**
     * Greys the control out and blocks input. For a state the user can fix, never for
     * permission gating: a slider the user may not move is rendered OUT by the caller.
     */
    disabled?: boolean;
    /** Id of the range input (the number input takes `<id>-exact`). Generated when omitted. */
    id?: string;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

// The range is 44px tall so the whole band is a touch target; the browser centres the
// track and thumb inside that box. `accent-color` is how a native range takes the org
// accent — its track and thumb cannot be painted with utilities.
const RANGE = 'block w-full min-w-0 h-11 m-0 rounded-md bg-transparent [accent-color:var(--sf-accent)]';

// The kit's text-input recipe (Field.tsx carries the same one), narrowed to a number box.
// The same recipe every Field input wears (one source), sized for a number. The ring is the
// recipe's own focus treatment, so the number box does not also carry the button outline.
const EXACT = cx(INPUT_CLASS, 'w-[92px] flex-none tabular-nums');

/** How many decimals a number carries in its shortest decimal form (`0.05` → 2). */
const decimalsOf = (n: number): number => {
    const text = String(n);
    const dot = text.indexOf('.');
    return dot === -1 ? 0 : text.length - dot - 1;
};

/**
 * The value the range would actually land on for a typed number: clamped to
 * [min, max], snapped to the step grid anchored at `min`, then clamped again because
 * `max` need not sit on the grid. Rounded to the grid's precision so 0.1 + 0.2-style
 * float residue never reaches the caller.
 */
function legaliseSliderValue(raw: number, min: number, max: number, step: number): number {
    const clamped = Math.min(max, Math.max(min, raw));
    const snapped = min + Math.round((clamped - min) / step) * step;
    const precision = Math.min(20, Math.max(decimalsOf(step), decimalsOf(min)));
    const rounded = Number(snapped.toFixed(precision));
    return Math.min(max, Math.max(min, rounded));
}

/**
 * Threshold and weighting control. A slider always shows its value as text, and the
 * value is editable another way when precision matters. Never a slider for a number
 * someone knows exactly.
 *
 * A native `<input type="range">` does the work — arrows, Home/End and PageUp/PageDown
 * are the platform's, not reimplemented here — tinted with the org accent, named by a
 * real label, with the value printed beside it and min/max as microlabels at the ends.
 * `precise` adds a paired number input bound to the same value: typing there moves the
 * range live, and what was typed is corrected to the value the range actually took
 * (clamped and snapped) when the box loses focus or Enter is pressed.
 */
export default function Slider({
    label,
    value,
    min,
    max,
    step = 1,
    onChange,
    unit,
    precise = false,
    disabled = false,
    id: idProp,
    className = '',
    ...rest
}: SliderProps) {
    const autoId = useId();
    const id = idProp ?? autoId;
    const exactId = `${id}-exact`;
    // What is in the number box while the user is typing. `null` means "show the value".
    // Kept as the raw string so a partial entry ("1" on the way to "15") is not snapped
    // out from under the keyboard; the box resyncs to the committed value on blur / Enter.
    const [draft, setDraft] = useState<string | null>(null);

    const valueText = unit ? `${value} ${unit}` : String(value);

    const handleRange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (disabled) return;
        // A range move supersedes anything half-typed in the box.
        setDraft(null);
        onChange(Number(e.target.value));
    };

    const handleExact = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (disabled) return;
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === '') return;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return;
        const legal = legaliseSliderValue(parsed, min, max, step);
        if (legal !== value) onChange(legal);
    };

    const commitExact = () => setDraft(null);

    return (
        <div className={cx('min-w-0', disabled && 'opacity-50 pointer-events-none', className)} {...rest}>
            <div className="flex items-baseline justify-between gap-3">
                <label htmlFor={id} className="text-[13px] text-ink">{label}</label>
                <span className="font-mono tabular-nums text-[12.5px] text-ink whitespace-nowrap">
                    {value}
                    {unit ? <span className="text-mute">{' '}{unit}</span> : null}
                </span>
            </div>
            <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                    <input
                        id={id}
                        type="range"
                        min={min}
                        max={max}
                        step={step}
                        value={value}
                        disabled={disabled}
                        aria-valuetext={valueText}
                        onChange={handleRange}
                        className={cx(RANGE, FOCUS)}
                    />
                    {/* The range already exposes min/max to assistive tech; the microlabels are sighted-only. */}
                    <div className="flex justify-between font-mono text-[10.5px] text-faint leading-none" aria-hidden="true">
                        <span>{min}</span>
                        <span>{max}</span>
                    </div>
                </div>
                {precise && (
                    <input
                        id={exactId}
                        type="number"
                        // A numeric keypad has no decimal point; a decimal step needs the decimal one.
                        inputMode={decimalsOf(step) > 0 ? 'decimal' : 'numeric'}
                        min={min}
                        max={max}
                        step={step}
                        value={draft ?? String(value)}
                        disabled={disabled}
                        aria-label={`${label}, exact value`}
                        onChange={handleExact}
                        onBlur={commitExact}
                        onKeyDown={(e) => { if (e.key === 'Enter') commitExact(); }}
                        className={EXACT}
                    />
                )}
            </div>
        </div>
    );
}
