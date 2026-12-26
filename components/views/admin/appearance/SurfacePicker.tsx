import React, { useCallback, useRef } from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import { Chip, MonoLabel } from '../../../shared/ui';
import { SURFACE_SWATCHES } from '../../../../lib/accentPresets';
import { describeFit, fitAccentForGround, THEME_GROUNDS, type AccentFit, type ThemeGround } from '../../../../lib/orgTheme';
import { IDENTITY_COPY } from './identityForm';

/**
 * The Dark / Light surface, chosen against the live door, each card carrying the ratio the accent
 * reaches AS TEXT on that ground (`fitAccentForGround`): `ok` when the colour clears 4.5:1 as
 * picked, `info` when the fit had to move it. Under the pair, the report: `describeFit(fit).word`
 * for the SELECTED ground and its note — the picker says what it did and which way (LIGHTENED on
 * dark, DARKENED on light), and never refuses. Then the honest scope line: the ground is the
 * public surfaces' and the member dashboard's default, and each member may choose their own
 * (Settings › Theme, lib/ground.ts).
 *
 * Two cards is one short of a Segmented, but the ratio chip is what makes the choice legible,
 * so it is a radio group on the PurposePicker contract.
 */

export interface SurfacePickerProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    value: ThemeGround;
    onChange: (ground: ThemeGround) => void;
    /** The draft accent, canonical #rrggbb — the ratios are its. */
    accent: string;
    /** The radiogroup's accessible name. */
    label: string;
    /**
     * The fit's report under the pair (default on). The console's Theme section draws the same facts in its own
     * MEASURED card (1k), so it turns this one off rather than say them twice.
     */
    report?: boolean;
    className?: string;
}

const NAMES: Record<ThemeGround, string> = { dark: 'Dark', light: 'Light' };

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const CARD_BASE = 'flex flex-1 min-w-0 items-center gap-[10px] rounded-[10px] border px-[13px] py-[13px] text-left transition-[border-color,background-color] duration-150';
const CARD_CHECKED = 'border-accent-line bg-accent-soft';
const CARD_UNCHECKED = 'border-line bg-panel-2 hover:border-line-strong';

const NOTE_TONE: Record<'ok' | 'info', { box: string; glyph: string }> = {
    ok: { box: 'border-ok/40', glyph: 'text-ok' },
    info: { box: 'border-info/40', glyph: 'text-info' },
};

export default function SurfacePicker({ value, onChange, accent, label, report: showReport = true, className = '', ...rest }: SurfacePickerProps) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
    const fits: Record<ThemeGround, AccentFit | null> = {
        dark: fitAccentForGround(accent, 'dark'),
        light: fitAccentForGround(accent, 'light'),
    };
    const selected = fits[value];
    const report = selected ? describeFit(selected) : null;

    const selectAt = useCallback((index: number) => {
        const n = THEME_GROUNDS.length;
        const i = ((index % n) + n) % n;
        const ground = THEME_GROUNDS[i];
        if (!ground) return;
        onChange(ground);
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
                selectAt(THEME_GROUNDS.length - 1);
                break;
            case ' ':
            case 'Enter':
                e.preventDefault();
                selectAt(index);
                break;
            default:
                break;
        }
    }, [selectAt]);

    return (
        <div className={cx('flex flex-col gap-[11px]', className)} {...rest}>
            <div role="radiogroup" aria-label={label} className="flex gap-[9px]">
                {THEME_GROUNDS.map((ground, index) => {
                    const checked = ground === value;
                    const fit = fits[ground];
                    return (
                        <button
                            key={ground}
                            ref={(el) => { buttonsRef.current[index] = el; }}
                            type="button"
                            role="radio"
                            aria-checked={checked}
                            tabIndex={checked ? 0 : -1}
                            data-ground-option={ground}
                            className={cx(CARD_BASE, checked ? CARD_CHECKED : CARD_UNCHECKED, FOCUS)}
                            onClick={() => onChange(ground)}
                            onKeyDown={(e) => onKeyDown(e, index)}
                        >
                            {/* The ground's own colour, as data from lib/accentPresets. */}
                            <span aria-hidden="true" className="size-4 flex-none rounded-[5px] border border-line-strong" style={{ background: SURFACE_SWATCHES[ground] }} />
                            <span className={cx('flex-1 text-[12.5px] leading-none', checked ? 'font-semibold text-ink' : 'font-medium text-mute')}>{NAMES[ground]}</span>
                            {fit && (
                                <Chip size="sm" tone={fit.adjusted ? 'info' : 'ok'} data-testid={`surface-ratio-${ground}`}>{fit.ratio.toFixed(1)}:1</Chip>
                            )}
                        </button>
                    );
                })}
            </div>
            {showReport && report && (
                <div className={cx('flex items-start gap-[9px] rounded-[9px] border px-3 py-[11px]', NOTE_TONE[report.tone].box)} data-testid="surface-fit-note" data-tone={report.tone}>
                    <i aria-hidden="true" className={cx('fa-solid fa-circle-half-stroke mt-[3px] flex-none text-[10px]', NOTE_TONE[report.tone].glyph)} />
                    <div className="min-w-0">
                        <MonoLabel as="div" size="xs" tone={report.tone} data-testid="surface-fit-word">{report.word}</MonoLabel>
                        {/* 12px, not the canvas's 11.5: the law's prose floor — these are sentences, not microlabels. */}
                        <p className="mt-2 text-[12px] leading-[1.55] text-mute text-pretty">{report.note}</p>
                    </div>
                </div>
            )}
            <p className="text-[12px] leading-[1.5] text-dim text-pretty" data-testid="surface-scope">{IDENTITY_COPY.surfaceScope}</p>
        </div>
    );
}
