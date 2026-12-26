import React, { useCallback, useId, useRef, useState } from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import { TextInput } from '../../../shared/ui';
import { ACCENT_PRESETS } from '../../../../lib/accentPresets';
import { brandInk } from '../../../../lib/orgTheme';
import { normalizeHexColor } from '../../../../lib/color';
import { IDENTITY_COPY } from './identityForm';

/**
 * The curated seven + a free hex. A `role="radiogroup"` of seven 42px swatches (the client home's
 * ServicePicker / PurposePicker contract: `<button type="button" role="radio" aria-checked>`,
 * roving tabindex, arrows move focus AND selection with wrap, Home / End, Space / Enter), then
 * "Or your own —" and a hex field. The swatch paints its preset's hex through `style` from
 * lib/accentPresets (this folder is colour-literal guarded; the data lives where the guard is
 * not), and the tick on the checked swatch wears the COMPUTED ink.
 *
 * The picker never refuses a colour. The hex field fires `onChange` the moment its text is a
 * hex `normalizeHexColor` accepts — six digits or three — and otherwise fires nothing; the
 * ratio and what the fit did are the SurfacePicker's report, not a gate here.
 */

export interface AccentPickerProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    /** The draft accent, canonical #rrggbb. A hex that matches no preset checks no swatch and sits in the field. */
    value: string;
    /** Fires with a CANONICAL #rrggbb only — a preset's hex, or a typed hex normalizeHexColor accepted. */
    onChange: (hex: string) => void;
    /** The radiogroup's accessible name, read before the checked swatch. */
    label: string;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const SWATCH = 'flex size-[42px] flex-none items-center justify-center rounded-[11px] border-2 transition-[border-color,box-shadow] duration-150';
const SWATCH_CHECKED = 'border-ink';
const SWATCH_UNCHECKED = 'border-transparent hover:border-line-strong';

export default function AccentPicker({ value, onChange, label, className = '', ...rest }: AccentPickerProps) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
    const hexId = useId();
    const current = normalizeHexColor(value);
    const checkedIndex = ACCENT_PRESETS.findIndex((p) => p.hex === current);

    // The field's text is the admin's, not the draft's: a half-typed "#f0b" must survive the
    // render, and a preset click must land in the field. Synced from `value` when it changes
    // from outside (a preset, a server merge) — the "adjust state on a prop change" pattern.
    // A change the field itself sent is not from outside: "#d94" on the way to "#d94f5c" is
    // already the colour "#dd9944", and writing that back over the field ate the next keys.
    // The field keeps its text whenever that text IS the value.
    const [typed, setTyped] = useState<string>(value);
    const [prevValue, setPrevValue] = useState<string>(value);
    if (value !== prevValue) {
        setPrevValue(value);
        if (normalizeHexColor(typed) !== normalizeHexColor(value)) setTyped(value);
    }
    const typedValid = typed.trim() === '' || normalizeHexColor(typed) !== null;

    const selectAt = useCallback((index: number) => {
        const n = ACCENT_PRESETS.length;
        const i = ((index % n) + n) % n;
        const preset = ACCENT_PRESETS[i];
        if (!preset) return;
        onChange(preset.hex);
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
                selectAt(ACCENT_PRESETS.length - 1);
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

    const onTyped = (e: React.ChangeEvent<HTMLInputElement>) => {
        const text = e.target.value;
        setTyped(text);
        const hex = normalizeHexColor(text);
        if (hex) onChange(hex);
    };

    return (
        <div className={cx('flex flex-col gap-3', className)} {...rest}>
            <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-[9px]">
                {ACCENT_PRESETS.map((preset, index) => {
                    const checked = index === checkedIndex;
                    // With no swatch checked (a custom hex) the first swatch is the group's tab stop.
                    const tabStop = checked || (checkedIndex === -1 && index === 0);
                    const ink = brandInk(preset.hex)?.ink;
                    return (
                        <button
                            key={preset.hex}
                            ref={(el) => { buttonsRef.current[index] = el; }}
                            type="button"
                            role="radio"
                            aria-checked={checked}
                            aria-label={preset.name}
                            title={preset.name}
                            tabIndex={tabStop ? 0 : -1}
                            data-hex={preset.hex}
                            className={cx(SWATCH, checked ? SWATCH_CHECKED : SWATCH_UNCHECKED, FOCUS)}
                            style={{ background: preset.hex, boxShadow: checked ? `0 0 18px -4px ${preset.hex}` : undefined }}
                            onClick={() => onChange(preset.hex)}
                            onKeyDown={(e) => onKeyDown(e, index)}
                        >
                            {/* The tick is a second carrier beside the ring and aria-checked: colour is never the only one. */}
                            {checked && <i aria-hidden="true" className="fa-solid fa-check text-[13px]" style={{ color: ink }} data-testid="accent-tick" />}
                        </button>
                    );
                })}
            </div>
            <div className="flex flex-wrap items-center gap-[10px]">
                {/* 12px, not the canvas's 11.5: the law's prose floor (sans sentences never go under it; mono microlabels are the one exemption). */}
                <label htmlFor={hexId} className="text-[12px] leading-[1.5] text-dim">{IDENTITY_COPY.ownColour}</label>
                {/* A sized wrapper: the kit field is w-full, and a width class on the field itself loses to it. */}
                <span className="w-[118px] flex-none">
                    <TextInput
                        id={hexId}
                        type="text"
                        inputMode="text"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={7}
                        placeholder={ACCENT_PRESETS[0].hex}
                        value={typed}
                        onChange={onTyped}
                        aria-invalid={typedValid ? undefined : true}
                        aria-describedby={typedValid ? undefined : `${hexId}-hint`}
                        className="font-mono tracking-[0.06em]"
                    />
                </span>
                {!typedValid && (
                    <span id={`${hexId}-hint`} className="text-[12px] leading-[1.5] text-dim">Six hex digits, like {ACCENT_PRESETS[0].hex}</span>
                )}
            </div>
        </div>
    );
}
